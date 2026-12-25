import { and, count as countRows, desc, eq, isNull, lte, or, type SQL } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { printLayouts, printLayoutVersions } from "../../../../db/schema/print-layouts.ts"
import { Database, isDatabaseConstraint, omitUndefined } from "../../../foundation/mod.ts"
import {
  ChosenLayoutInput,
  CreateLayoutInput,
  LayoutVersionInput,
  ListLayoutsInput,
  maxPrintLayouts,
  PrintLayout,
  PrintLayoutPoints,
  type PrintLayoutRule,
  PrintLayoutService,
  PrintLayoutSettings,
  PrintLayoutVersion,
  type ReleasedPrintOptions,
  RemoveLayoutInput,
  ResolveLayoutInput,
  SaveLayoutInput,
  UpdateLayoutInput,
} from "./contract.ts"
import {
  PrintLayoutDocumentTypeNotReleased,
  PrintLayoutNotFound,
  PrintLayoutOptionNotReleased,
  PrintLayoutRefused,
  PrintLayoutVersionConflict,
} from "./errors.ts"

const toVersion = (row: typeof printLayoutVersions.$inferSelect) =>
  Schema.decodeUnknownEffect(PrintLayoutVersion)({
    id: row.id,
    tenantId: row.tenantId,
    legalEntityId: row.legalEntityId,
    documentType: row.documentType,
    layoutId: row.layoutId,
    version: row.version,
    settings: row.settings,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  })

/** The first option a layout names that the owner did not release, or names twice. */
const unreleasedOption = (settings: PrintLayoutSettings, released: ReleasedPrintOptions) => {
  for (const [option, chosen, allowed] of [
    ["field", settings.fields, released.fields],
    ["column", settings.columns, released.columns],
  ] as const) {
    const seen = new Set<string>()

    for (const name of chosen) {
      if (!allowed.includes(name) || seen.has(name)) return { option, name }
      seen.add(name)
    }
  }

  return undefined
}

type LayoutRow = typeof printLayouts.$inferSelect

type VersionRow = typeof printLayoutVersions.$inferSelect

interface Scope {
  readonly tenantId: string
  readonly legalEntityId: string
  readonly documentType: string
}

const inScope = (scope: Scope) =>
  and(
    eq(printLayouts.tenantId, scope.tenantId),
    eq(printLayouts.legalEntityId, scope.legalEntityId),
    eq(printLayouts.documentType, scope.documentType),
    isNull(printLayouts.removedAt),
  )

const refused = (scope: Scope, reason: PrintLayoutRefused["reason"]) =>
  new PrintLayoutRefused({ tenantId: scope.tenantId, documentType: scope.documentType, reason })

const ruleColumns = (rule: PrintLayoutRule) => ({
  ruleKind: rule.kind,
  rulePartyId: rule.kind === "customer" ? rule.partyId : null,
  ruleCustomerGroupId: rule.kind === "customer_group" ? rule.customerGroupId : null,
  ruleLanguage: rule.kind === "party_language" ? rule.language : null,
})

/** The order in which rules win; a layout chosen when printing never matches by itself. */
const rulePrecedence = ["customer", "customer_group", "party_language", "default"]

const toLayout = (row: LayoutRow, version: VersionRow) =>
  Effect.gen(function* () {
    return yield* Schema.decodeUnknownEffect(PrintLayout)({
      id: row.id,
      name: row.name,
      rule: {
        kind: row.ruleKind,
        ...omitUndefined({
          partyId: row.rulePartyId ?? undefined,
          customerGroupId: row.ruleCustomerGroupId ?? undefined,
          language: row.ruleLanguage ?? undefined,
        }),
      },
      active: yield* toVersion(version),
    })
  })

const ruleKeys = [
  "print_layouts_customer_rule_key",
  "print_layouts_customer_group_rule_key",
  "print_layouts_party_language_rule_key",
]

/** The refusal behind a unique index: another layout has the name or the rule. */
const takenBy = <E>(scope: Scope, error: E) => {
  if (isDatabaseConstraint(error, "print_layouts_name_key")) return refused(scope, "name_taken")

  return ruleKeys.some((key) => isDatabaseConstraint(error, key))
    ? refused(scope, "rule_taken")
    : error
}

export const makePrintLayoutService = Effect.gen(function* () {
  const database = yield* Database
  const points = yield* PrintLayoutPoints

  /** The layouts of a scope with their active versions, the default first. */
  const activeRows = (scope: Scope, condition?: SQL) =>
    database.query(
      (db) =>
        db
          .selectDistinctOn([printLayouts.id], {
            layout: printLayouts,
            version: printLayoutVersions,
          })
          .from(printLayouts)
          .innerJoin(
            printLayoutVersions,
            and(
              eq(printLayoutVersions.tenantId, printLayouts.tenantId),
              eq(printLayoutVersions.legalEntityId, printLayouts.legalEntityId),
              eq(printLayoutVersions.documentType, printLayouts.documentType),
              eq(printLayoutVersions.layoutId, printLayouts.id),
            ),
          )
          .where(and(inScope(scope), condition))
          .orderBy(printLayouts.id, desc(printLayoutVersions.version)),
      "print_layouts.layout.list",
    )

  const releasedFor = (scope: Scope) => {
    const released = points.released(scope.documentType)

    return released === undefined
      ? Effect.fail(
          new PrintLayoutDocumentTypeNotReleased({
            tenantId: scope.tenantId,
            documentType: scope.documentType,
          }),
        )
      : Effect.succeed(released)
  }

  const checkOptions = (scope: Scope, settings: PrintLayoutSettings) =>
    Effect.gen(function* () {
      const unreleased = unreleasedOption(settings, yield* releasedFor(scope))

      if (unreleased !== undefined) {
        return yield* Effect.fail(
          new PrintLayoutOptionNotReleased({
            tenantId: scope.tenantId,
            documentType: scope.documentType,
            ...unreleased,
          }),
        )
      }

      return yield* Schema.encodeEffect(PrintLayoutSettings)(settings)
    })

  const checkRule = (scope: Scope, rule: PrintLayoutRule) =>
    Effect.gen(function* () {
      const released = yield* releasedFor(scope)

      if (!released.rules.includes(rule.kind)) {
        return yield* Effect.fail(refused(scope, "rule_not_released"))
      }
    })

  const findLayout = (scope: Scope, layoutId: string) =>
    Effect.gen(function* () {
      const [found] = yield* activeRows(scope, eq(printLayouts.id, layoutId))

      return (
        found ??
        (yield* Effect.fail(new PrintLayoutNotFound({ tenantId: scope.tenantId, layoutId })))
      )
    })

  const listLayouts = Effect.fn("PrintLayoutService.listLayouts")(function* (
    input: Schema.Codec.Encoded<typeof ListLayoutsInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ListLayoutsInput)(input)
    const rows = yield* activeRows(decoded)
    const isDefault = (row: (typeof rows)[number]) => row.layout.ruleKind === "default"

    return yield* Effect.forEach(
      [...rows.filter(isDefault), ...rows.filter((row) => !isDefault(row))],
      (row) => toLayout(row.layout, row.version),
    )
  })

  const resolveLayout = Effect.fn("PrintLayoutService.resolveLayout")(function* (
    input: Schema.Codec.Encoded<typeof ResolveLayoutInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ResolveLayoutInput)(input)
    const { partyId, customerGroupId, language } = decoded

    const rows = yield* activeRows(
      decoded,
      or(
        eq(printLayouts.ruleKind, "default"),
        eq(printLayouts.rulePartyId, partyId),
        customerGroupId === null
          ? undefined
          : eq(printLayouts.ruleCustomerGroupId, customerGroupId),
        language === null ? undefined : eq(printLayouts.ruleLanguage, language),
      ),
    )

    // The unique indexes leave at most one of each.
    const [row] = rows.toSorted(
      (left, right) =>
        rulePrecedence.indexOf(left.layout.ruleKind) -
        rulePrecedence.indexOf(right.layout.ruleKind),
    )

    return row === undefined ? null : yield* toVersion(row.version)
  })

  const insertVersion = (scope: Scope, values: typeof printLayoutVersions.$inferInsert) =>
    database
      .query(
        (db) => db.insert(printLayoutVersions).values(values).returning(),
        "print_layouts.version.create",
      )
      .pipe(
        Effect.mapError((error) => {
          if (isDatabaseConstraint(error, "print_layout_versions_form_fkey", "23503")) {
            return refused(scope, "form_not_published")
          }

          return isDatabaseConstraint(error, "print_layout_versions_version_key")
            ? new PrintLayoutVersionConflict({ ...scope, expectedVersion: values.version - 1 })
            : error
        }),
      )

  const insertLayout = (values: typeof printLayouts.$inferInsert) =>
    database.query(
      (db) => db.insert(printLayouts).values(values).returning(),
      "print_layouts.layout.create",
    )

  const createLayout = Effect.fn("PrintLayoutService.createLayout")(function* (
    input: Schema.Codec.Encoded<typeof CreateLayoutInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(CreateLayoutInput)(input)
    const { tenantId, legalEntityId, documentType, createdBy } = decoded
    const scope = { tenantId, legalEntityId, documentType }
    yield* checkRule(scope, decoded.rule)
    const settings = yield* checkOptions(scope, decoded.settings)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        // Locking the default makes saves of one document type wait for each other, so two of them
        // cannot both take the last place.
        const locked = yield* database.query(
          (db) =>
            db
              .select({ id: printLayouts.id })
              .from(printLayouts)
              .where(and(inScope(scope), eq(printLayouts.ruleKind, "default")))
              .for("update"),
          "print_layouts.default.lock",
        )

        if (locked.length === 0) return yield* Effect.fail(refused(scope, "default_missing"))

        const [count] = yield* database.query(
          (db) => db.select({ layouts: countRows() }).from(printLayouts).where(inScope(scope)),
          "print_layouts.layout.count",
        )

        if (count!.layouts >= maxPrintLayouts) {
          return yield* Effect.fail(refused(scope, "limit_reached"))
        }

        const [layout] = yield* insertLayout({
          ...scope,
          name: decoded.name,
          ...ruleColumns(decoded.rule),
          createdBy,
        }).pipe(Effect.mapError((error) => takenBy(scope, error)))

        const [version] = yield* database.query(
          (db) =>
            db
              .insert(printLayoutVersions)
              .values({ ...scope, layoutId: layout!.id, version: 1, settings, createdBy })
              .returning(),
          "print_layouts.version.create",
        )

        return yield* toLayout(layout!, version!)
      }),
      "print_layouts.layout.create",
    )
  })

  const updateLayout = Effect.fn("PrintLayoutService.updateLayout")(function* (
    input: Schema.Codec.Encoded<typeof UpdateLayoutInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(UpdateLayoutInput)(input)
    const { rule } = decoded
    const found = yield* findLayout(decoded, decoded.layoutId)

    if (rule !== undefined) {
      if (found.layout.ruleKind === "default") {
        return yield* Effect.fail(refused(decoded, "default_fixed"))
      }

      yield* checkRule(decoded, rule)
    }

    const [updated] = yield* database
      .query(
        (db) =>
          db
            .update(printLayouts)
            .set({
              name: decoded.name,
              ...(rule === undefined ? undefined : ruleColumns(rule)),
              updatedAt: new Date(),
            })
            .where(and(inScope(decoded), eq(printLayouts.id, decoded.layoutId)))
            .returning(),
        "print_layouts.layout.update",
      )
      .pipe(Effect.mapError((error) => takenBy(decoded, error)))

    if (updated === undefined) {
      return yield* Effect.fail(
        new PrintLayoutNotFound({ tenantId: decoded.tenantId, layoutId: decoded.layoutId }),
      )
    }

    return yield* toLayout(updated, found.version)
  })

  const removeLayout = Effect.fn("PrintLayoutService.removeLayout")(function* (
    input: Schema.Codec.Encoded<typeof RemoveLayoutInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(RemoveLayoutInput)(input)
    const { layout } = yield* findLayout(decoded, decoded.layoutId)

    if (layout.ruleKind === "default") return yield* Effect.fail(refused(decoded, "default_fixed"))

    yield* database.query(
      (db) =>
        db
          .update(printLayouts)
          .set({ removedAt: new Date(), updatedAt: new Date() })
          .where(and(inScope(decoded), eq(printLayouts.id, decoded.layoutId))),
      "print_layouts.layout.remove",
    )
  })

  const chosenVersion = Effect.fn("PrintLayoutService.chosenVersion")(function* (
    input: Schema.Codec.Encoded<typeof ChosenLayoutInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ChosenLayoutInput)(input)
    const { layout } = yield* findLayout(decoded, decoded.layoutId)

    if (layout.ruleKind !== "when_printing") {
      return yield* Effect.fail(refused(decoded, "not_chosen_when_printing"))
    }

    const [row] = yield* database.query(
      (db) =>
        db
          .select()
          .from(printLayoutVersions)
          .where(
            and(
              eq(printLayoutVersions.tenantId, decoded.tenantId),
              eq(printLayoutVersions.layoutId, layout.id),
              lte(printLayoutVersions.createdAt, new Date(decoded.issuedAt)),
            ),
          )
          .orderBy(desc(printLayoutVersions.version))
          .limit(1),
      "print_layouts.version.at_issue",
    )

    return row === undefined
      ? yield* Effect.fail(refused(decoded, "not_active_at_issue"))
      : yield* toVersion(row)
  })

  const saveLayout = Effect.fn("PrintLayoutService.saveLayout")(function* (
    input: Schema.Codec.Encoded<typeof SaveLayoutInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(SaveLayoutInput)(input)
    const { tenantId, legalEntityId, documentType, expectedVersion, createdBy } = decoded
    const scope = { tenantId, legalEntityId, documentType }
    const settings = yield* checkOptions(scope, decoded.settings)

    const current =
      decoded.layoutId === undefined
        ? (yield* activeRows(scope, eq(printLayouts.ruleKind, "default")))[0]
        : yield* findLayout(scope, decoded.layoutId)

    // Versions are dense, so inserting the next one fails on the version key when another save got
    // there first.
    if ((current?.version.version ?? 0) !== expectedVersion) {
      return yield* Effect.fail(new PrintLayoutVersionConflict({ ...scope, expectedVersion }))
    }

    const version = { ...scope, version: expectedVersion + 1, settings, createdBy }

    if (current !== undefined) {
      const [saved] = yield* insertVersion(scope, { ...version, layoutId: current.layout.id })

      return yield* toVersion(saved!)
    }

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const [layout] = yield* insertLayout({
          ...scope,
          name: "Standard",
          ruleKind: "default",
          createdBy,
        }).pipe(
          Effect.mapError((error) =>
            isDatabaseConstraint(error, "print_layouts_default_key") ||
            isDatabaseConstraint(error, "print_layouts_name_key")
              ? new PrintLayoutVersionConflict({ ...scope, expectedVersion })
              : error,
          ),
        )

        const [saved] = yield* insertVersion(scope, { ...version, layoutId: layout!.id })

        return yield* toVersion(saved!)
      }),
      "print_layouts.default.create",
    )
  })

  const layoutVersion = Effect.fn("PrintLayoutService.layoutVersion")(function* (
    input: Schema.Codec.Encoded<typeof LayoutVersionInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(LayoutVersionInput)(input)

    const [row] = yield* database.query(
      (db) =>
        db
          .select()
          .from(printLayoutVersions)
          .where(
            and(
              eq(printLayoutVersions.tenantId, decoded.tenantId),
              eq(printLayoutVersions.id, decoded.versionId),
            ),
          ),
      "print_layouts.version.get",
    )

    return row === undefined ? null : yield* toVersion(row)
  })

  return {
    listLayouts,
    resolveLayout,
    createLayout,
    updateLayout,
    removeLayout,
    chosenVersion,
    saveLayout,
    layoutVersion,
  } satisfies PrintLayoutService
})

export const PrintLayoutsLive = Layer.effect(PrintLayoutService, makePrintLayoutService)

/** Points from a fixed list of released document types, for the runtime and for tests. */
export const printLayoutPointsOf = (
  points: Iterable<{ readonly documentType: string } & ReleasedPrintOptions>,
) => {
  const released = new Map(
    [...points].map(({ documentType, fields, columns, rules }) => [
      documentType,
      { fields, columns, rules },
    ]),
  )

  return Layer.succeed(PrintLayoutPoints, { released: (type) => released.get(type) })
}
