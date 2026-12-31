import { and, eq } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { invoices } from "../../../../db/schema/billing.ts"
import {
  Database,
  type DatabaseFailure,
  type DocumentAsset,
} from "../../../../framework/foundation/mod.ts"
import type { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import {
  type DocumentTemplateImageNotFound,
  DocumentTemplateService,
} from "../../../../framework/modules/document-templates/mod.ts"
import { DocumentColorService } from "../../party/mod.ts"
import type { InvoiceDocumentSnapshot } from "./document.ts"
import { customerInvoiceData, type InvoiceForm, standardInvoiceForm } from "./invoice-form.ts"
import { BillingInvoiceLayout } from "./print-layout.ts"

type Snapshot = typeof InvoiceDocumentSnapshot.Type

/** The facts of an issued invoice in a published form of its company, in the color of the company. */
export const makeInvoiceFormPrinter = Effect.gen(function* () {
  const templates = yield* DocumentTemplateService
  const colors = yield* DocumentColorService

  const accentOf = (snapshot: Snapshot, issuedAt: Date) =>
    colors.printedWith({
      tenantId: snapshot.tenantId,
      legalEntityId: snapshot.payload.legalEntityId,
      issuedAt: issuedAt.toISOString(),
    })

  const printedWith = Effect.fnUntraced(function* (
    versionId: string,
    snapshot: Snapshot,
    issuedAt: Date,
  ) {
    return yield* templates.print({
      tenantId: snapshot.tenantId,
      documentType: "billing.customer_invoice",
      versionId,
      data: customerInvoiceData(snapshot.payload),
      identity: snapshot.source.id,
      issuedAt: snapshot.capturedAt,
      accent: yield* accentOf(snapshot, issuedAt),
    })
  })

  return { accentOf, printedWith }
})

/** Which form a stored PDF of an invoice has (ADR-0287). */
export interface InvoiceRenderForms {
  /** The form its print layout names, or the standard one when the company published none. */
  readonly formOf: (
    principal: Principal,
    snapshot: Snapshot,
  ) => Effect.Effect<InvoiceForm, AuthorizationDenied | DatabaseFailure>
  readonly imagesOf: (
    principal: Principal,
    tenantId: string,
    names: ReadonlyArray<string>,
  ) => Effect.Effect<
    ReadonlyArray<DocumentAsset>,
    AuthorizationDenied | DatabaseFailure | DocumentTemplateImageNotFound
  >
}

export const InvoiceRenderForms = Context.Service<InvoiceRenderForms>("tumaata/InvoiceRenderForms")

export const InvoiceRenderFormsLive = Layer.effect(
  InvoiceRenderForms,
  Effect.gen(function* () {
    const database = yield* Database
    const layouts = yield* BillingInvoiceLayout
    const templates = yield* DocumentTemplateService
    const printer = yield* makeInvoiceFormPrinter

    const formOf: InvoiceRenderForms["formOf"] = Effect.fn("InvoiceRenderForms.formOf")(
      function* (principal, snapshot) {
        const { tenantId, source } = snapshot

        const [invoice] = yield* database.query(
          (db) =>
            db
              .select({
                issuedAt: invoices.createdAt,
                layoutVersionId: invoices.printLayoutVersionId,
              })
              .from(invoices)
              .where(and(eq(invoices.tenantId, tenantId), eq(invoices.id, source.id))),
          "billing.render_form.invoice",
        )

        if (invoice === undefined) return standardInvoiceForm(snapshot)
        const { issuedAt, layoutVersionId } = invoice

        const layout =
          layoutVersionId === null
            ? null
            : yield* layouts
                .layoutVersion({ principal, tenantId, versionId: layoutVersionId })
                .pipe(Effect.catchTag("SchemaError", (error) => Effect.die(error)))

        const formVersionId = layout?.settings.formVersionId

        if (formVersionId == null) {
          return standardInvoiceForm(snapshot, yield* printer.accentOf(snapshot, issuedAt))
        }

        const { versionId, version, document, identity, fonts, images, ...printed } =
          yield* printer.printedWith(formVersionId, snapshot, issuedAt)

        return {
          templateId: `form-${versionId}`,
          templateVersion: version,
          layout: { document, identity, issuedAt: printed.issuedAt, fonts, images },
        }
      },
    )

    const imagesOf: InvoiceRenderForms["imagesOf"] = Effect.fn("InvoiceRenderForms.imagesOf")(
      (principal, tenantId, names) =>
        Effect.forEach(names, (name) =>
          templates
            .image({ principal, tenantId, documentType: "billing.customer_invoice", name })
            .pipe(
              Effect.map((content) => ({ assetId: name, content })),
              // Billing releases this type, and a published form names its images by their own names.
              Effect.catchTags({
                DocumentTemplateTypeNotReleased: Effect.die,
                SchemaError: Effect.die,
              }),
            ),
        ),
    )

    return { formOf, imagesOf }
  }),
)
