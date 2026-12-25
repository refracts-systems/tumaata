import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  DocumentAst,
  DocumentContext,
  documentContextFromSnapshot,
  DocumentNode,
  DocumentSnapshot,
  DocumentSnapshotInput,
  DocumentTableNode,
  DocumentTextNode,
  createDocumentAst,
  createDocumentSnapshot,
  FinancialMajorAmount,
  uuidv7,
  describedLine,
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
  documentType: Schema.Literal("purchase_order"),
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
      documentType: "purchase_order",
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

export const makePurchaseOrderDocumentAst = (
  snapshot: Schema.Codec.Encoded<typeof DocumentSnapshot>,
) =>
  Effect.gen(function* () {
    const { snapshotId, payload } = yield* Schema.decodeUnknownEffect(
      PurchaseOrderDocumentSnapshot,
    )(snapshot)

    const nodes: DocumentNode[] = [
      DocumentTextNode.make({ value: "PURCHASE ORDER" }),
      DocumentTextNode.make({ value: `Order ${payload.number}` }),
      DocumentTextNode.make({ value: `From ${payload.issuer.name}` }),
      DocumentTextNode.make({ value: `Supplier ${payload.supplier.name}` }),
      DocumentTextNode.make({ value: `Confirmed ${payload.confirmedAt}` }),
      DocumentTableNode.make({
        headers: ["No", "Item", "Quantity", "Unit", "Unit Price", "Net"],
        rows: payload.lines.map((line) => [
          line.position.toString(),
          describedLine(`${line.productCode} ${line.productName}`, line.description),
          line.quantity,
          line.unitOfMeasure,
          line.unitPrice,
          line.netAmount,
        ]),
      }),
      DocumentTextNode.make({ value: `Total ${payload.currency} ${payload.total}` }),
      DocumentTextNode.make({ value: `Estimated tax ${payload.currency} ${payload.taxTotal}` }),
      DocumentTextNode.make({ value: `Grand total ${payload.currency} ${payload.grandTotal}` }),
    ]

    return yield* createDocumentAst({
      snapshotId,
      documentType: "purchase_order",
      astVersion: 2,
      nodes,
    })
  })

export type PurchaseOrderDocumentAst = DocumentAst

export type PurchaseOrderDocumentContext = DocumentContext
