import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { checkTemplate, type TemplateProblem } from "./check.ts"
import type { DocumentContract } from "./data-contract.ts"
import { FormEdit } from "./edit.ts"
import { checkLegibility } from "./legibility.ts"
import { type FormDraft, type FormFrame, isSimple, SimpleForm } from "./simple.ts"
import { checkSimple } from "./simple-check.ts"
import { FormTemplate } from "./template.ts"

/** What a program needs to write a form without the screen: its shape, and every mistake in it. */

export interface ReleasedForm {
  readonly contract: DocumentContract
  readonly frame: FormFrame
}

const JsonObject = Schema.Record(Schema.String, Schema.Json)

const documentOf = (title: string, schema: Schema.Constraint) => {
  const { schema: root, definitions } = Schema.toJsonSchemaDocument(schema)

  return Schema.decodeUnknownSync(JsonObject)({
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title,
    ...root,
    $defs: definitions,
  })
}

const Contract = ({ type, version }: DocumentContract) =>
  Schema.Struct({ type: Schema.Literal(type), version: Schema.Literal(version) })

const named = <Fields extends Schema.Struct.Fields>(
  item: Schema.Struct<Fields>,
  fields: ReadonlyArray<{ readonly field: string }>,
) =>
  Schema.Array(
    Schema.Struct({ ...item.fields, field: Schema.Literals(fields.map(({ field }) => field)) }),
  )

/** The shapes of both levels and of an edit, as JSON Schema documents, for one document type. */
export const draftSchemas = ({ contract, frame }: ReleasedForm) => ({
  simple: documentOf(
    `Simple form: ${contract.type}`,
    Schema.Struct({
      ...SimpleForm.fields,
      contract: Contract(contract),
      facts: named(SimpleForm.fields.facts.value, frame.facts),
      columns: named(SimpleForm.fields.columns.value, frame.lines.columns),
    }),
  ),
  advanced: documentOf(
    `Advanced form: ${contract.type}`,
    Schema.Struct({ ...FormTemplate.fields, contract: Contract(contract) }),
  ),
  edit: documentOf("Edit of a form", FormEdit),
})

/** Every reason a form cannot be published. A simple form's are named by its own parts. */
export const checkDraft = (
  released: ReleasedForm,
  draft: FormDraft,
  images?: ReadonlySet<string>,
): ReadonlyArray<TemplateProblem> =>
  isSimple(draft)
    ? checkSimple({ ...released, form: draft }, images)
    : [
        ...checkTemplate(released.contract, draft, images),
        ...checkLegibility(released.contract, draft),
      ]

/** Reads a form that may have any shape, and says what is wrong with it. */
export const readDraft = (value: Schema.Json): Result.Result<FormDraft, TemplateProblem> => {
  // One level is named, so that its own mistakes are told and not those of both.
  const saysSimple = Object(value) === value && "simple" in Object(value)

  const read: Result.Result<FormDraft, Schema.SchemaError> = saysSimple
    ? Schema.decodeUnknownResult(SimpleForm, { errors: "all" })(value)
    : Schema.decodeUnknownResult(FormTemplate, { errors: "all" })(value)

  return Result.mapError(read, ({ message }) => ({
    kind: "malformed",
    node: "form",
    detail: message,
  }))
}
