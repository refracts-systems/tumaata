import { and, eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { invoices } from "../../../../db/schema/billing.ts"
import { canonicalizeJson, Database } from "../../../../framework/foundation/mod.ts"
import type { Principal } from "../../../../framework/modules/auth/mod.ts"
import {
  AuthorizationService,
  reachingCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { PartyService } from "../../party/mod.ts"
import { BillingCapabilities } from "./capabilities.ts"
import { makeBillingDocumentLoader } from "./document-store.ts"
import {
  GetInvoiceRenderInput,
  type InvoiceRenderInput,
  InvoiceRenderEvaluationService,
  PrepareInvoiceRenderInput,
  StageInvoiceRenderInput,
} from "./render-contract.ts"
import { InvoiceRenderForms } from "./render-form.ts"
import {
  InvoiceRenderInputInvalid,
  makeInvoiceRenderInput,
  validateInvoiceRenderInput,
} from "./render-input.ts"
import { makePostgresInvoiceRenderStore } from "./render-postgres.ts"

export const makeInvoiceRenderEvaluationService = Effect.gen(function* () {
  const authorization = yield* AuthorizationService
  const database = yield* Database
  const parties = yield* PartyService
  const loadDocument = yield* makeBillingDocumentLoader
  const store = yield* makePostgresInvoiceRenderStore
  const forms = yield* InvoiceRenderForms

  /** Refuses a layout that is not the invoice in the form its company prints it in. */
  const requireOwnForm = Effect.fnUntraced(function* (
    principal: Principal,
    { snapshot, ast, request }: InvoiceRenderInput,
  ) {
    const expected = yield* makeInvoiceRenderInput(
      snapshot,
      yield* forms.formOf(principal, snapshot),
      { ...request, astId: ast.astId },
    )

    const named = ({ templateId, templateVersion, assetVersions }: typeof request) =>
      canonicalizeJson({ templateId, templateVersion, assetVersions })

    const reason =
      ast.checksum !== expected.ast.checksum
        ? "ast"
        : named(request) !== named(expected.request)
          ? "request"
          : null

    if (reason !== null) {
      yield* Effect.fail(
        new InvoiceRenderInputInvalid({
          tenantId: snapshot.tenantId,
          invoiceId: snapshot.source.id,
          reason,
        }),
      )
    }
  })

  /** The request, once its invoice is in a legal entity the caller may read. */
  const readable = Effect.fnUntraced(function* (
    input: Schema.Codec.Encoded<typeof GetInvoiceRenderInput>,
  ) {
    const { decoded, require } = yield* reachingCommand(authorization)(
      GetInvoiceRenderInput,
      BillingCapabilities.documentRead,
    )(input)

    const [invoice] = yield* database.query(
      (db) =>
        db
          .select({ legalEntityId: invoices.legalEntityId })
          .from(invoices)
          .where(and(eq(invoices.tenantId, decoded.tenantId), eq(invoices.id, decoded.invoiceId))),
      "billing.render_input.legal_entity",
    )

    if (invoice !== undefined) yield* require(invoice.legalEntityId)

    return decoded
  })

  return {
    stage: Effect.fn("BillingRenderEvaluation.stage")(function* (
      input: Schema.Codec.Encoded<typeof StageInvoiceRenderInput>,
    ) {
      const { decoded, require } = yield* reachingCommand(authorization)(
        StageInvoiceRenderInput,
        BillingCapabilities.customerInvoiceCreate,
      )(input)

      const checked = yield* validateInvoiceRenderInput(decoded.input)

      if (decoded.tenantId !== checked.snapshot.tenantId) {
        return yield* Effect.fail(
          new InvoiceRenderInputInvalid({
            tenantId: decoded.tenantId,
            invoiceId: checked.snapshot.source.id,
            reason: "tenant",
          }),
        )
      }

      return yield* database.withTransaction(
        Effect.gen(function* () {
          const invoice = yield* loadDocument(decoded.tenantId, checked.snapshot.source.id, true)

          yield* require(invoice.legalEntityId)

          const prior = yield* store.find(decoded.tenantId, checked.snapshot.source.id)

          if (prior !== null) return yield* store.put(checked)
          const issued = yield* store.findIssued(decoded.tenantId, checked.snapshot.source.id)

          if (issued !== null) {
            yield* requireOwnForm(decoded.principal, checked)

            return yield* store.put(checked)
          }

          const names = yield* parties.lockDocumentParties({
            principal: decoded.principal,
            tenantId: decoded.tenantId,
            legalEntityId: checked.snapshot.payload.legalEntityId,
            counterpartyId: checked.snapshot.payload.partyId,
          })

          if (names.issuer.name !== checked.snapshot.payload.issuerName) {
            return yield* Effect.fail(
              new InvoiceRenderInputInvalid({
                tenantId: decoded.tenantId,
                invoiceId: checked.snapshot.source.id,
                reason: "issuer_name",
              }),
            )
          }

          if (names.counterparty.name !== checked.snapshot.payload.customerName) {
            return yield* Effect.fail(
              new InvoiceRenderInputInvalid({
                tenantId: decoded.tenantId,
                invoiceId: checked.snapshot.source.id,
                reason: "customer_name",
              }),
            )
          }

          yield* requireOwnForm(decoded.principal, checked)

          return yield* store.put(checked)
        }),
        "billing.render_input.verify_parties",
      )
    }),
    prepare: Effect.fn("BillingRenderEvaluation.prepare")(function* (
      input: Schema.Codec.Encoded<typeof PrepareInvoiceRenderInput>,
    ) {
      const { rendererVersion, correlationId } =
        yield* Schema.decodeUnknownEffect(PrepareInvoiceRenderInput)(input)

      const { principal, tenantId, invoiceId } = yield* readable(input)
      const issued = yield* store.findIssued(tenantId, invoiceId)

      if (issued === null) return null

      return yield* makeInvoiceRenderInput(issued, yield* forms.formOf(principal, issued), {
        rendererVersion,
        correlationId,
      })
    }),
    getImages: Effect.fn("BillingRenderEvaluation.getImages")(function* (
      input: Schema.Codec.Encoded<typeof GetInvoiceRenderInput>,
    ) {
      const { principal, tenantId, invoiceId } = yield* readable(input)
      const stored = yield* store.find(tenantId, invoiceId)

      return stored === null
        ? []
        : yield* forms.imagesOf(principal, tenantId, stored.ast.layout.images)
    }),
    get: Effect.fn("BillingRenderEvaluation.get")(function* (
      input: Schema.Codec.Encoded<typeof GetInvoiceRenderInput>,
    ) {
      const decoded = yield* readable(input)

      return yield* store.find(decoded.tenantId, decoded.invoiceId)
    }),
    getIssuedSnapshot: Effect.fn("BillingRenderEvaluation.getIssuedSnapshot")(function* (
      input: Schema.Codec.Encoded<typeof GetInvoiceRenderInput>,
    ) {
      const decoded = yield* readable(input)

      return yield* store.findIssued(decoded.tenantId, decoded.invoiceId)
    }),
    getArtifact: Effect.fn("BillingRenderEvaluation.getArtifact")(function* (
      input: Schema.Codec.Encoded<typeof GetInvoiceRenderInput>,
    ) {
      const decoded = yield* readable(input)

      return yield* store.findArtifact(decoded.tenantId, decoded.invoiceId)
    }),
  } satisfies InvoiceRenderEvaluationService
})

export const InvoiceRenderEvaluationLive = Layer.effect(
  InvoiceRenderEvaluationService,
  makeInvoiceRenderEvaluationService,
)
