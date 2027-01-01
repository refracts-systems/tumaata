import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  DocumentContext,
  documentContextFromSnapshot,
  DocumentSnapshot,
  DocumentSnapshotInput,
  createDocumentSnapshot,
  FinancialMajorAmount,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import { DocumentParties, DocumentPartyIdentity } from "../../party/mod.ts"
import { Product } from "../../product/mod.ts"
import { PurchaseOrder } from "./contract.ts"
import { PurchaseOrderInvalidState } from "./errors.ts"

const Uuid = Schema.String.check(Schema.isUUID())

export const DocumentParty = Schema.Struct({
  name: DocumentParties.fields.issuer.fields.name,
  ...DocumentPartyIdentity.fields,
})

export type DocumentParty = Schema.Schema.Type<typeof DocumentParty>

/** What a confirmed order says, whatever changes afterwards in the records it was made from. */
export const PurchaseOrderDocumentPayload = Schema.Struct({
  documentType: Schema.Literal("procurement.purchase_order"),
  number: Schema.String,
  legalEntityId: Uuid,
  supplierAccountId: Uuid,
  confirmedAt: Schema.String,
  currency: Schema.String,
  /** The supplier's language, or null when Party records none (ADR-0186). */
  documentLanguage: DocumentParties.fields.documentLanguage,
  issuer: DocumentParty,
  supplier: DocumentParty,
  /** Before tax; the tax is an estimate and the bill decides it. */
  total: FinancialMajorAmount,
  taxTotal: FinancialMajorAmount,
  grandTotal: FinancialMajorAmount,
  lines: Schema.Array(
    Schema.Struct({
      id: Uuid,
      position: Schema.Int,
      productId: Uuid,
      productCode: Product.fields.code,
      productName: Product.fields.name,
      unitOfMeasure: Product.fields.unitOfMeasure,
      /** Absent on an order confirmed before lines had one. */
      description: Schema.optionalKey(Schema.NullOr(Schema.String)),
      quantity: Schema.String,
      unitPrice: FinancialMajorAmount,
      taxCodeId: Schema.NullOr(Uuid),
      netAmount: FinancialMajorAmount,
      taxRate: Schema.String,
      taxAmount: FinancialMajorAmount,
    }),
  ).check(Schema.isMinLength(1)),
})

export type PurchaseOrderDocumentPayload = Schema.Schema.Type<typeof PurchaseOrderDocumentPayload>

export const PurchaseOrderDocumentSnapshotInput = Schema.Struct({
  snapshotId: Schema.optionalKey(Uuid),
  capturedAt: DocumentSnapshotInput.fields.capturedAt,
  legalEntityId: Uuid,
  documentLanguage: PurchaseOrderDocumentPayload.fields.documentLanguage,
  issuer: DocumentParty,
  supplier: DocumentParty,
  /** The code and name of every product on the order. */
  products: Schema.Array(
    Schema.Struct({
      id: Product.fields.id,
      code: Product.fields.code,
      name: Product.fields.name,
    }),
  ),
})

export type PurchaseOrderDocumentSnapshotInput = Schema.Schema.Type<
  typeof PurchaseOrderDocumentSnapshotInput
>

export const PurchaseOrderDocumentSnapshot = Schema.Struct({
  ...DocumentSnapshot.fields,
  source: Schema.Struct({
    owner: Schema.Literal("procurement"),
    type: Schema.Literal("purchase_order"),
    id: Uuid,
  }),
  payload: PurchaseOrderDocumentPayload,
})

export type PurchaseOrderDocumentSnapshot = Schema.Schema.Type<typeof PurchaseOrderDocumentSnapshot>

/** The snapshot confirmation stores; `db/schema/procurement.ts` checks the version and the keys. */
export const makePurchaseOrderDocumentSnapshot = (
  order: Schema.Codec.Encoded<typeof PurchaseOrder>,
  input: Schema.Codec.Encoded<typeof PurchaseOrderDocumentSnapshotInput>,
) =>
  Effect.gen(function* () {
    const decodedOrder = yield* Schema.decodeUnknownEffect(PurchaseOrder)(order)

    const { products, snapshotId, capturedAt, ...facts } = yield* Schema.decodeUnknownEffect(
      PurchaseOrderDocumentSnapshotInput,
    )(input)

    if (decodedOrder.status !== "confirmed") {
      return yield* Effect.fail(
        new PurchaseOrderInvalidState({
          tenantId: decodedOrder.tenantId,
          purchaseOrderId: decodedOrder.id,
          status: decodedOrder.status,
        }),
      )
    }

    const byId = new Map(products.map((product) => [product.id, product]))

    // An order from before its facts were recorded has nulls, which the payload refuses.
    const payload = yield* Schema.decodeUnknownEffect(PurchaseOrderDocumentPayload)({
      ...decodedOrder,
      ...facts,
      documentType: "procurement.purchase_order",
      lines: decodedOrder.lines.map((line) => ({
        ...line,
        productId: line.itemId,
        productCode: byId.get(line.itemId)?.code,
        productName: byId.get(line.itemId)?.name,
      })),
    })

    return yield* createDocumentSnapshot({
      snapshotId: snapshotId ?? uuidv7(),
      tenantId: decodedOrder.tenantId,
      source: {
        owner: "procurement",
        type: "purchase_order",
        id: decodedOrder.id,
      },
      capturedAt,
      schemaVersion: 2,
      payload,
    })
  })

export const makePurchaseOrderDocumentContext = (
  snapshot: Schema.Codec.Encoded<typeof DocumentSnapshot>,
) =>
  Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(PurchaseOrderDocumentSnapshot)(snapshot)

    return documentContextFromSnapshot(decoded)
  })

export type PurchaseOrderDocumentContext = DocumentContext
