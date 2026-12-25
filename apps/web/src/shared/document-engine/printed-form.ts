import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { decodeResponse, requestJson } from "../api.ts"
import { type ApiScope, runRequest } from "../runtime.ts"
import type { RenderJob } from "./protocol.ts"

/** A template, a document laid out by one, or an image is larger than a record. */
export const largeAnswer = 4 * 1024 * 1024

/** An issued document laid out by its tenant's form (ADR-0235): what the engine reads. */
export const PrintedForm = Schema.Struct({
  name: Schema.String,
  version: Schema.Int,
  document: Schema.Struct({
    title: Schema.String,
    author: Schema.String,
    language: Schema.Literals(["id", "en"]),
    mark: Schema.NullOr(Schema.String),
    sections: Schema.Array(Schema.Record(Schema.String, Schema.Json)),
  }),
  identity: Schema.String,
  issuedAt: Schema.String,
  fonts: Schema.Array(Schema.Literals(["sans", "serif", "mono"])),
  images: Schema.Array(Schema.String),
})

export type PrintedForm = typeof PrintedForm.Type

export const getTemplateImage = (documentType: string, name: string) =>
  requestJson(
    `/document-templates/${encodeURIComponent(documentType)}/images/${encodeURIComponent(name)}`,
    "GET",
    undefined,
    largeAnswer,
  ).pipe(
    Effect.flatMap((body) =>
      decodeResponse(Schema.Struct({ content: Schema.Uint8ArrayFromBase64 }), body),
    ),
    Effect.map(({ content }) => content),
  )

/** The form with the images it names, ready for the engine. */
export const jobOf = async (
  scope: ApiScope,
  documentType: string,
  form: PrintedForm,
): Promise<RenderJob> => {
  const images = await Promise.all(
    form.images.map(
      async (name) =>
        [name, await runRequest(scope, getTemplateImage(documentType, name))] as const,
    ),
  )

  return {
    request: { document: form.document, identity: form.identity, issuedAt: form.issuedAt },
    fonts: form.fonts,
    images: new Map(images),
  }
}
