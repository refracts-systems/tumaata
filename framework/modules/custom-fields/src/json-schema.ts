import * as Schema from "effect/Schema"

import { type CustomFieldDefinition, maxCustomFieldReferences } from "./contract.ts"

/** What a value has to look like, in the words of JSON Schema. */
const ValueSchema = Schema.Struct({
  title: Schema.String,
  description: Schema.String,
  type: Schema.optionalKey(Schema.Literals(["string", "boolean", "array"])),
  pattern: Schema.optionalKey(Schema.String),
  format: Schema.optionalKey(Schema.Literals(["date", "uuid"])),
  maxLength: Schema.optionalKey(Schema.Int),
  oneOf: Schema.optionalKey(
    Schema.Array(Schema.Struct({ const: Schema.String, title: Schema.String })),
  ),
  items: Schema.optionalKey(
    Schema.Struct({ type: Schema.Literal("string"), format: Schema.Literal("uuid") }),
  ),
  minItems: Schema.optionalKey(Schema.Int),
  maxItems: Schema.optionalKey(Schema.Int),
  uniqueItems: Schema.optionalKey(Schema.Boolean),
})

type ValueSchema = Schema.Schema.Type<typeof ValueSchema>

const Clearing = Schema.Struct({ type: Schema.Literal("null") })

/**
 * The values a write may send for one document type, as a JSON Schema document (ADR-0176 decision 7).
 * It says what a new value may be: an option that was retired is left out, although documents keep it.
 */
export const CustomFieldsJsonSchema = Schema.Struct({
  $schema: Schema.Literal("https://json-schema.org/draft/2020-12/schema"),
  title: Schema.String,
  type: Schema.Literal("object"),
  additionalProperties: Schema.Literal(false),
  properties: Schema.Record(
    Schema.String,
    Schema.Union([ValueSchema, Schema.Struct({ anyOf: Schema.Tuple([ValueSchema, Clearing]) })]),
  ),
})

export type CustomFieldsJsonSchema = Schema.Schema.Type<typeof CustomFieldsJsonSchema>

type ValueRule = Omit<ValueSchema, "title" | "description"> & { readonly says?: string }

const ruleOf: Readonly<
  Record<CustomFieldDefinition["kind"], (definition: CustomFieldDefinition) => ValueRule>
> = {
  text: () => ({ type: "string", pattern: "\\S", maxLength: 500 }),
  number: () => ({
    type: "string",
    pattern: "^-?\\d{1,18}(\\.\\d{1,6})?$",
    says: "A decimal number as text, with at most six decimals.",
  }),
  date: () => ({ type: "string", format: "date", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
  boolean: () => ({ type: "boolean" }),
  choice: ({ options }) => ({
    oneOf: (options ?? []).flatMap(({ code, label, retired }) =>
      retired ? [] : [{ const: code, title: label }],
    ),
  }),
  reference: ({ many, referenceTarget }) =>
    many
      ? {
          type: "array",
          items: { type: "string", format: "uuid" },
          minItems: 1,
          maxItems: maxCustomFieldReferences,
          uniqueItems: true,
          says: `The ids of active ${referenceTarget} documents.`,
        }
      : {
          type: "string",
          format: "uuid",
          says: `The id of an active ${referenceTarget} document.`,
        },
}

const describe = (definition: CustomFieldDefinition) => {
  const { says, ...keywords } = ruleOf[definition.kind](definition)
  const clearing = definition.required ? "Required." : "Null clears it."

  const value: ValueSchema = {
    title: definition.label,
    description: says === undefined ? clearing : `${says} ${clearing}`,
    ...keywords,
  }

  return definition.required ? value : { anyOf: [value, { type: "null" }] as const }
}

/**
 * Describes the fields of a document type. A write merges, so no field is listed as required: one that
 * the document has already may be left out, and a required field cannot be cleared.
 */
export const customFieldsJsonSchema = (
  documentType: string,
  definitions: ReadonlyArray<CustomFieldDefinition>,
): CustomFieldsJsonSchema => ({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: `Custom fields of ${documentType}`,
  type: "object",
  additionalProperties: false,
  properties: Object.fromEntries(
    definitions.map((definition) => [definition.key, describe(definition)]),
  ),
})
