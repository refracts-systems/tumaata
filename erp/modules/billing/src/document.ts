import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  createDocumentAst,
  createDocumentSnapshot,
  DocumentSnapshot,
  DocumentSnapshotInput,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import { BillingDocument, BillingDocumentLine } from "./contract.ts"
import { DocumentBillingAddress } from "../../party/mod.ts"
import { type InvoiceForm, standardInvoiceForm } from "./invoice-form.ts"

const NonEmptyString = Schema.String.check(Schema.isPattern(/\S/))

const UuidV7 = Schema.String.check(
  Schema.isUUID(),
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i),
)

export const CustomerInvoiceDocument = Schema.Struct({
  ...BillingDocument.fields,
  kind: Schema.Literal("customer_invoice"),
})

export const InvoiceDocumentPayload = Schema.Struct({
  number: NonEmptyString,
  invoiceDate: BillingDocument.fields.invoiceDate,
  legalEntityId: BillingDocument.fields.legalEntityId,
  partyId: BillingDocument.fields.partyId,
  issuerName: NonEmptyString,
  customerName: NonEmptyString,
  subtotal: BillingDocument.fields.subtotal,
  taxTotal: BillingDocument.fields.taxTotal,
  total: BillingDocument.fields.total,
  currency: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/))),
  billingAddress: Schema.optionalKey(DocumentBillingAddress),
  originalTerms: Schema.optionalKey(
    Schema.Struct({
      termId: Schema.NullOr(BillingDocument.fields.id),
      name: Schema.NullOr(NonEmptyString),
      netDays: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3650 })),
      source: Schema.Literals(["order", "issuance"]),
      dueDate: BillingDocument.fields.invoiceDate,
    }),
  ),
  lines: Schema.Array(
    Schema.Struct({
      description: NonEmptyString,
      quantity: BillingDocumentLine.fields.quantity,
      unitPrice: BillingDocumentLine.fields.unitPrice,
      netAmount: BillingDocumentLine.fields.netAmount,
      taxAmount: BillingDocumentLine.fields.taxAmount,
    }),
  ).check(Schema.isMinLength(1)),
})

export const InvoiceDocumentSnapshotInput = Schema.Struct({
  snapshotId: Schema.optionalKey(UuidV7),
  capturedAt: DocumentSnapshotInput.fields.capturedAt,
  issuerName: NonEmptyString,
  customerName: NonEmptyString,
})

export const InvoiceDocumentAstInput = Schema.Struct({
  astId: UuidV7,
})

export const InvoiceDocumentSnapshot = Schema.Struct({
  ...DocumentSnapshot.fields,
  snapshotId: UuidV7,
  source: Schema.Struct({
    owner: Schema.Literal("billing"),
    type: Schema.Literal("customer_invoice"),
    id: BillingDocument.fields.id,
  }),
  payload: InvoiceDocumentPayload,
})

/** Evaluation only: production issuance must obtain names from their owner in the posting transaction. */
export const makeInvoiceDocumentSnapshot = Effect.fn("Billing.makeInvoiceDocumentSnapshot")(
  function* (
    document: Schema.Codec.Encoded<typeof CustomerInvoiceDocument>,
    input: Schema.Codec.Encoded<typeof InvoiceDocumentSnapshotInput>,
  ) {
    const invoice = yield* Schema.decodeUnknownEffect(CustomerInvoiceDocument)(document)
    const decoded = yield* Schema.decodeUnknownEffect(InvoiceDocumentSnapshotInput)(input)

    const payload = yield* Schema.decodeUnknownEffect(InvoiceDocumentPayload)({
      number: invoice.number,
      invoiceDate: invoice.invoiceDate,
      legalEntityId: invoice.legalEntityId,
      partyId: invoice.partyId,
      issuerName: decoded.issuerName,
      customerName: decoded.customerName,
      subtotal: invoice.subtotal,
      taxTotal: invoice.taxTotal,
      total: invoice.total,
      lines: invoice.lines,
    })

    const source = { owner: "billing", type: "customer_invoice", id: invoice.id } as const

    const snapshot = yield* createDocumentSnapshot({
      snapshotId: decoded.snapshotId ?? uuidv7(),
      tenantId: invoice.tenantId,
      source,
      capturedAt: decoded.capturedAt,
      schemaVersion: 1,
      payload,
    })

    return { ...snapshot, source, payload } satisfies Schema.Schema.Type<
      typeof InvoiceDocumentSnapshot
    >
  },
)

/** The page description of an invoice, in the standard form unless its company has another. */
export const makeInvoiceDocumentAst = Effect.fn("Billing.makeInvoiceDocumentAst")(function* (
  snapshot: Schema.Codec.Encoded<typeof InvoiceDocumentSnapshot>,
  input: Schema.Codec.Encoded<typeof InvoiceDocumentAstInput>,
  form?: InvoiceForm,
) {
  const decoded = yield* Schema.decodeUnknownEffect(InvoiceDocumentSnapshot)(snapshot)
  const { astId } = yield* Schema.decodeUnknownEffect(InvoiceDocumentAstInput)(input)

  return yield* createDocumentAst({
    astId,
    snapshotId: decoded.snapshotId,
    documentType: "billing.customer_invoice",
    astVersion: 2,
    layout: (form ?? standardInvoiceForm(decoded)).layout,
  })
})
