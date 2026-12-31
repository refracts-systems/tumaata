import { and, asc, eq, or, type SQL, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"

import { customFieldDefinitions, customFieldValues } from "../../../../db/schema/custom-fields.ts"
import { Database, isDatabaseConstraint } from "../../../foundation/mod.ts"
import {
  type FieldRules,
  isNegative,
  type ListCondition,
  ListConditionRefused,
  type ListFieldDescription,
  operatorsOf,
  predicateOf,
  requireAllowed,
} from "../../list-filters/mod.ts"
import {
  ChangeOptionsInput,
  type CustomFieldDefinition,
  type CustomFieldOption,
  CustomFieldPoints,
  CustomFieldReferences,
  type CustomFieldScope,
  CustomFieldService,
  type CustomFieldUsage,
  CustomFieldValue,
  type CustomFieldValues,
  DefineFieldInput,
  DocumentValuesInput,
  FilterDocumentsInput,
  ListFieldsInput,
  MatchDocumentsInput,
  maxCustomFieldOptions,
  maxFilteredDocuments,
  type ReferenceTarget,
  SetValuesInput,
} from "./contract.ts"
import {
  CustomFieldAlreadyDefined,
  CustomFieldDocumentTypeNotReleased,
  CustomFieldFilterTooBroad,
  CustomFieldNotDefined,
  CustomFieldReferenceNotReleased,
  CustomFieldRequired,
  CustomFieldValueInvalid,
} from "./errors.ts"
import { expectedReference, mismatch, referencedIds } from "./values.ts"

const toDefinition = (row: typeof customFieldDefinitions.$inferSelect): CustomFieldDefinition => ({
  id: row.id,
  tenantId: row.tenantId,
  documentType: row.documentType,
  key: row.key,
  label: row.label,
  kind: row.kind,
  required: row.required,
  choices: row.choices?.flatMap((option) => (option.retired ? [] : [option.code])) ?? null,
  options: row.choices,
  referenceTarget: row.referenceTarget,
  many: row.many,
  position: row.position,
})

type OptionInput = Schema.Schema.Type<typeof ChangeOptionsInput>["options"][number]

/** The options after a change: matched by code, in their order, the new ones last. */
const mergeOptions = (
  current: ReadonlyArray<CustomFieldOption>,
  changes: ReadonlyArray<OptionInput>,
) => {
  const byCode = new Map(current.map((option) => [option.code, option]))

  for (const { code, label, retired } of changes) {
    byCode.set(code, {
      code,
      label: label.trim(),
      retired: retired ?? byCode.get(code)?.retired ?? false,
    })
  }

  return [...byCode.values()]
}

const isFilterable = (kind: CustomFieldDefinition["kind"]) =>
  kind === "choice" || kind === "reference" || kind === "boolean"

/** A list filters by every kind but text, and any document can lack a value (ADR-0288). */
const filterRules = ({ kind, options }: CustomFieldDefinition): FieldRules | undefined =>
  kind === "text"
    ? undefined
    : {
        kind,
        nullable: true,
        // A retired option still finds the documents that have it.
        ...(options !== null && { codes: options.map(({ code }) => code) }),
      }

/** The stored values a condition is about; one that is negated or asks for no value names what to leave out. */
const holds = (field: CustomFieldDefinition, condition: ListCondition, today: string) => {
  if (condition.operator === "filled" || condition.operator === "empty") {
    // The index of the kind has the rows; without its own condition it would not be used.
    if (field.kind === "number") return sql`${customFieldValues.numberValue} is not null`

    if (field.kind === "date") return sql`${customFieldValues.dateValue} is not null`

    return sql`${customFieldValues.filterable}`
  }

  if (condition.operator === "one_of" || condition.operator === "none_of") {
    const stored = (value: string) =>
      sql`${JSON.stringify(field.kind === "boolean" ? value === "true" : value)}::jsonb`

    const any = field.many
      ? or(
          ...condition.values.map(
            (value) => sql`${customFieldValues.value} @> ${JSON.stringify([value])}::jsonb`,
          ),
        )
      : sql`${customFieldValues.value} in (${sql.join(condition.values.map(stored), sql`, `)})`

    return and(sql`${customFieldValues.filterable}`, any)
  }

  return field.kind === "date"
    ? predicateOf(customFieldValues.dateValue, "date", condition, today)
    : predicateOf(customFieldValues.numberValue, "numeric", condition, today)
}

const isStoredValue = Schema.is(CustomFieldValue)

export const makeCustomFieldService = Effect.gen(function* () {
  const database = yield* Database
  const points = yield* CustomFieldPoints
  const references = yield* CustomFieldReferences

  const definitionsOf = (tenantId: string, documentType: string) =>
    database
      .query(
        (db) =>
          db
            .select()
            .from(customFieldDefinitions)
            .where(
              and(
                eq(customFieldDefinitions.tenantId, tenantId),
                eq(customFieldDefinitions.documentType, documentType),
              ),
            )
            .orderBy(asc(customFieldDefinitions.position), asc(customFieldDefinitions.key)),
        "custom_fields.definition.list",
      )
      .pipe(Effect.map((rows) => rows.map(toDefinition)))

  const valuesOf = (tenantId: string, documentType: string, documentId: string) =>
    database
      .query(
        (db) =>
          db
            .select({ key: customFieldValues.key, value: customFieldValues.value })
            .from(customFieldValues)
            .where(
              and(
                eq(customFieldValues.tenantId, tenantId),
                eq(customFieldValues.documentType, documentType),
                eq(customFieldValues.documentId, documentId),
              ),
            ),
        "custom_fields.value.list",
      )
      .pipe(
        Effect.map((rows): CustomFieldValues => {
          const values: Record<string, CustomFieldValue> = {}

          for (const row of rows) {
            if (isStoredValue(row.value)) values[row.key] = row.value
          }

          return values
        }),
      )

  const invalid = (
    field: { readonly tenantId: string; readonly documentType: string; readonly key: string },
    expected: string,
  ) =>
    Effect.fail(
      new CustomFieldValueInvalid({
        tenantId: field.tenantId,
        documentType: field.documentType,
        key: field.key,
        expected,
      }),
    )

  const releasedTarget = (field: Schema.Schema.Type<typeof DefineFieldInput>) => {
    const { tenantId, documentType, referenceTarget = "" } = field

    return references.target(referenceTarget) === undefined
      ? Effect.fail(
          new CustomFieldReferenceNotReleased({ tenantId, documentType, referenceTarget }),
        )
      : Effect.succeed(referenceTarget)
  }

  /** The options or the target of a new field; every other kind has neither. */
  const kindSettings = Effect.fnUntraced(function* (
    field: Schema.Schema.Type<typeof DefineFieldInput>,
  ) {
    if (field.many === true && field.kind !== "reference") {
      return yield* invalid(field, "several values only for a reference field")
    }

    if (field.kind === "reference") {
      return { choices: null, referenceTarget: yield* releasedTarget(field) }
    }

    if (field.kind !== "choice") return { choices: null, referenceTarget: null }

    const options =
      field.options ?? (field.choices ?? []).map((code) => ({ code, label: code, retired: false }))

    return options.length === 0
      ? yield* invalid(field, "at least one choice for a choice field")
      : { choices: mergeOptions([], options), referenceTarget: null }
  })

  const defineField = Effect.fn("CustomFieldService.defineField")(function* (
    input: Schema.Codec.Encoded<typeof DefineFieldInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(DefineFieldInput)(input)

    if (!points.allows(decoded.documentType)) {
      return yield* Effect.fail(
        new CustomFieldDocumentTypeNotReleased({
          tenantId: decoded.tenantId,
          documentType: decoded.documentType,
        }),
      )
    }

    const { choices, referenceTarget } = yield* kindSettings(decoded)

    const rows = yield* database
      .query(
        (db) =>
          db
            .insert(customFieldDefinitions)
            .values({
              tenantId: decoded.tenantId,
              documentType: decoded.documentType,
              key: decoded.key,
              label: decoded.label.trim(),
              kind: decoded.kind,
              required: decoded.required ?? false,
              choices,
              referenceTarget,
              many: decoded.many ?? false,
              position: sql`coalesce((
                select max(${customFieldDefinitions.position}) + 1
                from ${customFieldDefinitions}
                where ${customFieldDefinitions.tenantId} = ${decoded.tenantId}
                  and ${customFieldDefinitions.documentType} = ${decoded.documentType}
              ), 0)`,
            })
            .returning(),
        "custom_fields.definition.create",
      )
      .pipe(
        Effect.mapError((error) =>
          isDatabaseConstraint(error, "custom_field_definitions_key", "23505")
            ? new CustomFieldAlreadyDefined({
                tenantId: decoded.tenantId,
                documentType: decoded.documentType,
                key: decoded.key,
              })
            : error,
        ),
      )

    return toDefinition(rows[0]!)
  })

  const changeOptions = Effect.fn("CustomFieldService.changeOptions")(function* (
    input: Schema.Codec.Encoded<typeof ChangeOptionsInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ChangeOptionsInput)(input)
    const { tenantId, documentType, key } = decoded

    const field = and(
      eq(customFieldDefinitions.tenantId, tenantId),
      eq(customFieldDefinitions.documentType, documentType),
      eq(customFieldDefinitions.key, key),
    )

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const [row] = yield* database.query(
          (db) => db.select().from(customFieldDefinitions).where(field).for("update"),
          "custom_fields.definition.lock",
        )

        if (row === undefined) {
          return yield* Effect.fail(new CustomFieldNotDefined({ tenantId, documentType, key }))
        }

        if (row.choices === null) return yield* invalid(decoded, "options only for a choice field")

        const choices = mergeOptions(row.choices, decoded.options)

        if (choices.length > maxCustomFieldOptions) {
          return yield* invalid(decoded, `at most ${maxCustomFieldOptions} options`)
        }

        const [changed] = yield* database.query(
          (db) =>
            db
              .update(customFieldDefinitions)
              .set({ choices, updatedAt: new Date() })
              .where(field)
              .returning(),
          "custom_fields.definition.change_options",
        )

        return toDefinition(changed!)
      }),
      "custom_fields.definition.change_options",
    )
  })

  const listFields = Effect.fn("CustomFieldService.listFields")(function* (
    input: Schema.Codec.Encoded<typeof ListFieldsInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ListFieldsInput)(input)

    return yield* definitionsOf(decoded.tenantId, decoded.documentType)
  })

  const countUsage = Effect.fn("CustomFieldService.countUsage")(function* (
    input: Schema.Codec.Encoded<typeof ListFieldsInput>,
  ) {
    const { tenantId, documentType } = yield* Schema.decodeUnknownEffect(ListFieldsInput)(input)
    const definitions = yield* definitionsOf(tenantId, documentType)

    // Only a choice is counted per value; it is stored as its code.
    const code = sql<
      string | null
    >`case when ${customFieldDefinitions.kind} = 'choice' then ${customFieldValues.value} #>> '{}' end`

    const counts = yield* database.query(
      (db) =>
        db
          .select({ key: customFieldValues.key, code, documents: sql<number>`count(*)::int` })
          .from(customFieldValues)
          .innerJoin(
            customFieldDefinitions,
            and(
              eq(customFieldDefinitions.tenantId, customFieldValues.tenantId),
              eq(customFieldDefinitions.documentType, customFieldValues.documentType),
              eq(customFieldDefinitions.key, customFieldValues.key),
            ),
          )
          .where(
            and(
              eq(customFieldValues.tenantId, tenantId),
              eq(customFieldValues.documentType, documentType),
            ),
          )
          .groupBy(sql`1`, sql`2`),
      "custom_fields.usage",
    )

    return definitions.map((definition): CustomFieldUsage => {
      const found = counts.filter((count) => count.key === definition.key)
      const perCode = new Map(found.map((count) => [count.code, count.documents]))

      return {
        key: definition.key,
        documents: found.reduce((total, count) => total + count.documents, 0),
        options:
          definition.options?.map((option) => ({
            code: option.code,
            documents: perCode.get(option.code) ?? 0,
          })) ?? null,
      }
    })
  })

  /** The documents with a value for every key that fits; none of a part of them. */
  const documentsWith = Effect.fnUntraced(function* (
    { tenantId, documentType }: { readonly tenantId: string; readonly documentType: string },
    conditions: ReadonlyMap<string, SQL>,
    match: "every" | "any",
  ) {
    const rows = yield* database.query(
      (db) =>
        db
          .select({ documentId: customFieldValues.documentId })
          .from(customFieldValues)
          .where(
            and(
              eq(customFieldValues.tenantId, tenantId),
              eq(customFieldValues.documentType, documentType),
              or(
                ...[...conditions].map(([key, fits]) => and(eq(customFieldValues.key, key), fits)),
              ),
            ),
          )
          .groupBy(customFieldValues.documentId)
          .having(sql`count(*) >= ${match === "every" ? conditions.size : 1}`)
          .limit(maxFilteredDocuments + 1),
      "custom_fields.value.match",
    )

    if (rows.length > maxFilteredDocuments) {
      return yield* Effect.fail(
        new CustomFieldFilterTooBroad({ tenantId, documentType, limit: maxFilteredDocuments }),
      )
    }

    return rows.map(({ documentId }) => documentId)
  })

  const filterDocuments = Effect.fn("CustomFieldService.filterDocuments")(function* (
    input: Schema.Codec.Encoded<typeof FilterDocumentsInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(FilterDocumentsInput)(input)
    const { tenantId, documentType } = decoded
    const definitions = yield* definitionsOf(tenantId, documentType)
    const byKey = new Map(definitions.map((definition) => [definition.key, definition]))
    const filters = Object.entries(decoded.filters)

    for (const [key] of filters) {
      const definition = byKey.get(key)

      if (definition === undefined) {
        return yield* Effect.fail(new CustomFieldNotDefined({ tenantId, documentType, key }))
      }

      if (!isFilterable(definition.kind)) {
        return yield* invalid(definition, "a choice, reference, or yes/no field to filter by")
      }
    }

    // A list of references matches when it contains the id.
    const matches = filters.map(
      ([key, value]) =>
        [
          key,
          and(
            sql`${customFieldValues.filterable}`,
            byKey.get(key)!.many
              ? sql`${customFieldValues.value} @> ${JSON.stringify([value])}::jsonb`
              : eq(customFieldValues.value, value),
          )!,
        ] as const,
    )

    return yield* documentsWith(decoded, new Map(matches), "every")
  })

  /** The field of a condition, when a list can filter by it and it takes the operator and the values. */
  const filteredField = Effect.fnUntraced(function* (
    tenantId: string,
    definitions: ReadonlyArray<CustomFieldDefinition>,
    condition: ListCondition,
  ) {
    const filterable = definitions.filter(({ kind }) => kind !== "text")
    const field = filterable.find(({ key }) => key === condition.field)

    if (field === undefined) {
      return yield* Effect.fail(
        new ListConditionRefused({
          tenantId,
          field: condition.field,
          wrong: "field",
          allowed: filterable.map(({ key }) => key),
        }),
      )
    }

    yield* requireAllowed(tenantId, filterRules(field)!, condition)

    return field
  })

  const matchDocuments = Effect.fn("CustomFieldService.matchDocuments")(function* (
    input: Schema.Codec.Encoded<typeof MatchDocumentsInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(MatchDocumentsInput)(input)
    const { tenantId, documentType, conditions, today } = decoded

    if (conditions.length === 0) return { keep: undefined, leaveOut: [] }

    const definitions = yield* definitionsOf(tenantId, documentType)
    const keep = new Map<string, SQL>()
    const leaveOut = new Map<string, SQL>()

    for (const condition of conditions) {
      const field = yield* filteredField(tenantId, definitions, condition)

      // Two conditions on one field are both about its one value; of two that leave out, either does.
      const fits = holds(field, condition, today)

      if (isNegative(condition) || condition.operator === "empty") {
        leaveOut.set(field.key, or(leaveOut.get(field.key), fits)!)
      } else keep.set(field.key, and(keep.get(field.key), fits)!)
    }

    return {
      keep: keep.size === 0 ? undefined : yield* documentsWith(decoded, keep, "every"),
      leaveOut: leaveOut.size === 0 ? [] : yield* documentsWith(decoded, leaveOut, "any"),
    }
  })

  const listFilters = Effect.fn("CustomFieldService.listFilters")(function* (
    input: Schema.Codec.Encoded<typeof ListFieldsInput>,
  ) {
    const { tenantId, documentType } = yield* Schema.decodeUnknownEffect(ListFieldsInput)(input)
    const definitions = yield* definitionsOf(tenantId, documentType)

    return definitions.flatMap((field): ReadonlyArray<ListFieldDescription> => {
      const rules = filterRules(field)

      return rules === undefined
        ? []
        : [
            {
              key: field.key,
              group: "custom",
              kind: rules.kind,
              operators: operatorsOf(rules),
              label: field.label,
              options: field.options?.map(({ code, label }) => ({ code, label })) ?? null,
              referenceTarget: field.referenceTarget,
              currency: null,
            },
          ]
    })
  })

  const getValues = Effect.fn("CustomFieldService.getValues")(function* (
    input: Schema.Codec.Encoded<typeof DocumentValuesInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(DocumentValuesInput)(input)

    return yield* valuesOf(decoded.tenantId, decoded.documentType, decoded.documentId)
  })

  /**
   * Every newly named document must be active in the scope. One the document already names stays
   * valid when it becomes inactive.
   */
  const checkReferences = Effect.fnUntraced(function* (
    field: CustomFieldDefinition,
    value: CustomFieldValue,
    current: CustomFieldValue,
    scope: CustomFieldScope,
  ) {
    const kept = new Set(referencedIds(current))
    const added = referencedIds(value).filter((id) => !kept.has(id))

    if (field.kind !== "reference" || added.length === 0) return

    const target = references.target(field.referenceTarget ?? "")

    const active = new Set(
      (target === undefined ? [] : yield* target.resolve(field.tenantId, added, scope)).flatMap(
        (document) => (document.active ? [document.id] : []),
      ),
    )

    if (!added.every((id) => active.has(id))) {
      return yield* invalid(field, expectedReference(field))
    }
  })

  const checkValue = Effect.fnUntraced(function* (
    field: CustomFieldDefinition,
    value: Exclude<CustomFieldValue, null>,
    current: CustomFieldValue,
    scope: CustomFieldScope,
  ) {
    const expected = mismatch(field, value, current)

    if (expected !== undefined) return yield* invalid(field, expected)
    yield* checkReferences(field, value, current, scope)
  })

  const setValues = Effect.fn("CustomFieldService.setValues")(function* (
    input: Schema.Codec.Encoded<typeof SetValuesInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(SetValuesInput)(input)
    const { tenantId, documentType, documentId } = decoded
    const definitions = yield* definitionsOf(tenantId, documentType)
    const byKey = new Map(definitions.map((definition) => [definition.key, definition]))
    const current = yield* valuesOf(tenantId, documentType, documentId)

    for (const [key, value] of Object.entries(decoded.values)) {
      const definition = byKey.get(key)

      if (definition === undefined) {
        return yield* Effect.fail(new CustomFieldNotDefined({ tenantId, documentType, key }))
      }

      if (value !== null) {
        yield* checkValue(definition, value, current[key] ?? null, decoded.scope)
      }
    }

    const merged = { ...current, ...decoded.values }

    // A required field needs a value after the write, so a new required field blocks edits of
    // documents that lack it until it is filled in.
    for (const definition of definitions) {
      if (definition.required && (merged[definition.key] ?? null) === null) {
        return yield* Effect.fail(
          new CustomFieldRequired({ tenantId, documentType, key: definition.key }),
        )
      }
    }

    yield* database.transaction(async (tx) => {
      for (const [key, value] of Object.entries(decoded.values)) {
        if (value === null) {
          await tx
            .delete(customFieldValues)
            .where(
              and(
                eq(customFieldValues.tenantId, tenantId),
                eq(customFieldValues.documentType, documentType),
                eq(customFieldValues.documentId, documentId),
                eq(customFieldValues.key, key),
              ),
            )
        } else {
          const { kind } = byKey.get(key)!
          const text = Predicate.isString(value) ? value : null

          const compared = {
            numberValue: kind === "number" ? text : null,
            dateValue: kind === "date" ? text : null,
          }

          await tx
            .insert(customFieldValues)
            .values({
              tenantId,
              documentType,
              documentId,
              key,
              value,
              filterable: isFilterable(kind),
              ...compared,
            })
            .onConflictDoUpdate({
              target: [
                customFieldValues.tenantId,
                customFieldValues.documentType,
                customFieldValues.documentId,
                customFieldValues.key,
              ],
              set: { value, ...compared, updatedAt: new Date() },
            })
        }
      }
    }, "custom_fields.value.set")

    return yield* valuesOf(tenantId, documentType, documentId)
  })

  return {
    defineField,
    changeOptions,
    listFields,
    countUsage,
    filterDocuments,
    matchDocuments,
    listFilters,
    getValues,
    setValues,
  } satisfies CustomFieldService
})

export const CustomFieldsLive = Layer.effect(CustomFieldService, makeCustomFieldService)

/** Points from a fixed list of document types, for the runtime and for tests. */
export const customFieldPointsOf = (documentTypes: Iterable<string>) => {
  const released = new Set(documentTypes)

  return Layer.succeed(CustomFieldPoints, { allows: (type) => released.has(type) })
}

/**
 * The registry of the released reference points. A released point without a target, or the reverse,
 * is a wiring defect and stops the start.
 */
export const customFieldReferencesOf = <R>(
  released: Iterable<string>,
  targets: ReadonlyArray<Effect.Effect<ReferenceTarget, never, R>>,
) =>
  Layer.effect(
    CustomFieldReferences,
    Effect.gen(function* () {
      const provided = yield* Effect.all(targets)
      const byType = new Map(provided.map((target) => [target.documentType, target]))
      const expected = [...released].toSorted().join(", ")
      const actual = [...byType.keys()].toSorted().join(", ")

      if (expected !== actual) {
        return yield* Effect.die(
          new TypeError(`reference points [${expected}] do not match their targets [${actual}]`),
        )
      }

      return { target: (documentType) => byType.get(documentType) }
    }),
  )
