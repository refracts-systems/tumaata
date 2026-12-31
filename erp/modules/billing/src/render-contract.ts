import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  type DatabaseFailure,
  type DocumentAsset,
  type DocumentHashFailure,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import type { DocumentTemplateImageNotFound } from "../../../../framework/modules/document-templates/mod.ts"
import type { LegalEntityNotFound, PartyNotFound } from "../../party/mod.ts"
import type { BillingDocumentNotFound } from "./errors.ts"
import type { InvoiceDocumentSnapshot } from "./document.ts"
import {
  InvoiceRenderInput as InvoiceRenderInputSchema,
  type InvoiceRenderInputInvalid,
} from "./render-input.ts"

export type InvoiceRenderInput = Schema.Schema.Type<typeof InvoiceRenderInputSchema>

export const StageInvoiceRenderInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  input: InvoiceRenderInputSchema,
})

export const GetInvoiceRenderInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  invoiceId: Uuid,
})

export const PrepareInvoiceRenderInput = Schema.Struct({
  ...GetInvoiceRenderInput.fields,
  rendererVersion: Schema.String,
  correlationId: Schema.String,
})

export const InvoiceRenderArtifact = Schema.Struct({
  artifactId: Uuid,
  tenantId: Uuid,
  invoiceId: Uuid,
  snapshotId: Uuid,
  astId: Uuid,
  renderFingerprint: InvoiceRenderInputSchema.fields.request.fields.renderFingerprint,
  contentHash: InvoiceRenderInputSchema.fields.snapshot.fields.checksum,
  content: Schema.Uint8Array,
  pageCount: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2_147_483_647 })),
})

export type InvoiceRenderArtifact = Schema.Schema.Type<typeof InvoiceRenderArtifact>

export class InvoiceRenderInputConflict extends Schema.TaggedError<InvoiceRenderInputConflict>()(
  "InvoiceRenderInputConflict",
  {
    tenantId: Uuid,
    invoiceId: Uuid,
    reason: Schema.Literals(["invoice_mismatch", "existing_input", "identity_in_use"]),
  },
) {}

type StageFailure =
  | AuthorizationDenied
  | DatabaseFailure
  | BillingDocumentNotFound
  | DocumentHashFailure
  | InvoiceRenderInputConflict
  | InvoiceRenderInputInvalid
  | LegalEntityNotFound
  | PartyNotFound
  | Schema.SchemaError

/** Isolated evaluation only; this layer is not composed into the production runtime. */
export interface InvoiceRenderEvaluationService {
  /** What `stage` takes for an issued invoice, in the form it prints in; null without issued facts. */
  readonly prepare: (
    input: Schema.Codec.Encoded<typeof PrepareInvoiceRenderInput>,
  ) => Effect.Effect<
    InvoiceRenderInput | null,
    AuthorizationDenied | DatabaseFailure | DocumentHashFailure | Schema.SchemaError
  >
  /** The images the staged layout places. */
  readonly getImages: (
    input: Schema.Codec.Encoded<typeof GetInvoiceRenderInput>,
  ) => Effect.Effect<
    ReadonlyArray<DocumentAsset>,
    AuthorizationDenied | DatabaseFailure | DocumentTemplateImageNotFound | Schema.SchemaError
  >
  readonly stage: (
    input: Schema.Codec.Encoded<typeof StageInvoiceRenderInput>,
  ) => Effect.Effect<InvoiceRenderInput, StageFailure>
  readonly get: (
    input: Schema.Codec.Encoded<typeof GetInvoiceRenderInput>,
  ) => Effect.Effect<
    InvoiceRenderInput | null,
    AuthorizationDenied | DatabaseFailure | Schema.SchemaError
  >
  readonly getIssuedSnapshot: (
    input: Schema.Codec.Encoded<typeof GetInvoiceRenderInput>,
  ) => Effect.Effect<
    Schema.Schema.Type<typeof InvoiceDocumentSnapshot> | null,
    AuthorizationDenied | DatabaseFailure | Schema.SchemaError
  >
  readonly getArtifact: (
    input: Schema.Codec.Encoded<typeof GetInvoiceRenderInput>,
  ) => Effect.Effect<
    InvoiceRenderArtifact | null,
    AuthorizationDenied | DatabaseFailure | Schema.SchemaError
  >
}

export const InvoiceRenderEvaluationService = Context.Service<InvoiceRenderEvaluationService>(
  "tumaata/InvoiceRenderEvaluationService",
)
