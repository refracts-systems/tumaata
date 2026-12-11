import { and, desc, eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { printLayoutVersions } from "../../../../db/schema/print-layouts.ts"
import { Database, isDatabaseConstraint } from "../../../foundation/mod.ts"
import {
  ActiveLayoutInput,
  LayoutVersionInput,
  PrintLayoutPoints,
  PrintLayoutService,
  PrintLayoutSettings,
  PrintLayoutVersion,
  type ReleasedPrintOptions,
  SaveLayoutInput,
} from "./contract.ts"
import {
  PrintLayoutDocumentTypeNotReleased,
  PrintLayoutOptionNotReleased,
  PrintLayoutVersionConflict,
} from "./errors.ts"

const toVersion = (row: typeof printLayoutVersions.$inferSelect) =>
  Schema.decodeUnknownEffect(PrintLayoutVersion)({
    id: row.id,
    tenantId: row.tenantId,
    legalEntityId: row.legalEntityId,
    documentType: row.documentType,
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

export const makePrintLayoutService = Effect.gen(function* () {
  const database = yield* Database
  const points = yield* PrintLayoutPoints

  const latest = (tenantId: string, legalEntityId: string, documentType: string) =>
    database.query(
      (db) =>
        db
          .select()
          .from(printLayoutVersions)
          .where(
            and(
              eq(printLayoutVersions.tenantId, tenantId),
              eq(printLayoutVersions.legalEntityId, legalEntityId),
              eq(printLayoutVersions.documentType, documentType),
            ),
          )
          .orderBy(desc(printLayoutVersions.version))
          .limit(1),
      "print_layouts.version.latest",
    )

  const activeLayout = Effect.fn("PrintLayoutService.activeLayout")(function* (
    input: Schema.Codec.Encoded<typeof ActiveLayoutInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ActiveLayoutInput)(input)
    const [row] = yield* latest(decoded.tenantId, decoded.legalEntityId, decoded.documentType)

    return row === undefined ? null : yield* toVersion(row)
  })

  const saveLayout = Effect.fn("PrintLayoutService.saveLayout")(function* (
    input: Schema.Codec.Encoded<typeof SaveLayoutInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(SaveLayoutInput)(input)
    const { tenantId, legalEntityId, documentType, expectedVersion } = decoded
    const released = points.released(documentType)

    if (released === undefined) {
      return yield* Effect.fail(new PrintLayoutDocumentTypeNotReleased({ tenantId, documentType }))
    }

    const unreleased = unreleasedOption(decoded.settings, released)

    if (unreleased !== undefined) {
      return yield* Effect.fail(
        new PrintLayoutOptionNotReleased({ tenantId, documentType, ...unreleased }),
      )
    }

    const conflict = new PrintLayoutVersionConflict({
      tenantId,
      legalEntityId,
      documentType,
      expectedVersion,
    })

    const [current] = yield* latest(tenantId, legalEntityId, documentType)

    // Versions are dense, so inserting the next one fails on the version key when another save got
    // there first.
    if ((current?.version ?? 0) !== expectedVersion) return yield* Effect.fail(conflict)

    const settings = yield* Schema.encodeEffect(PrintLayoutSettings)(decoded.settings)

    const rows = yield* database
      .query(
        (db) =>
          db
            .insert(printLayoutVersions)
            .values({
              tenantId,
              legalEntityId,
              documentType,
              version: expectedVersion + 1,
              settings,
              createdBy: decoded.createdBy,
            })
            .returning(),
        "print_layouts.version.create",
      )
      .pipe(
        Effect.mapError((error) =>
          isDatabaseConstraint(error, "print_layout_versions_version_key") ? conflict : error,
        ),
      )

    return yield* toVersion(rows[0]!)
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

  return { activeLayout, saveLayout, layoutVersion } satisfies PrintLayoutService
})

export const PrintLayoutsLive = Layer.effect(PrintLayoutService, makePrintLayoutService)

/** Points from a fixed list of released document types, for the runtime and for tests. */
export const printLayoutPointsOf = (
  points: Iterable<{ readonly documentType: string } & ReleasedPrintOptions>,
) => {
  const released = new Map(
    [...points].map(({ documentType, fields, columns }) => [documentType, { fields, columns }]),
  )

  return Layer.succeed(PrintLayoutPoints, { released: (type) => released.get(type) })
}
