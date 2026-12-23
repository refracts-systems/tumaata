import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { BillingService, type BillingDocumentType } from "../../billing/mod.ts"
import { StockKeepingService } from "../../inventory/mod.ts"
import { ProcurementService, PurchaseDocumentService } from "../../procurement/mod.ts"
import { SalesDocumentService, SalesService } from "../../sales/mod.ts"
import { SettlementService } from "../../settlement/mod.ts"
import { arrangeChain, billingState, type FlowNode, instantDate, paymentState } from "./chain.ts"
import {
  ChainInput,
  type CommonFailure,
  DocumentsService,
  type Lookup,
  type LookupCandidate,
  LookupInput,
  type Pipeline,
  PipelineInput,
  SerialLookupInput,
  type SerialTrace,
} from "./contract.ts"
import { DocumentNotFound } from "./errors.ts"
import { unbilledStage } from "./pipeline.ts"
import { makeReferences } from "./references.ts"

/**
 * Where a chain begins once the requested document is traced back to its source. The legal entity
 * comes from the document that has one; it is null while the customer or supplier has none, and no
 * billing document can exist then.
 */
type Root = {
  readonly kind: "quotation" | "order" | "purchase_order" | "document"
  readonly id: string
  readonly legalEntityId: string | null
}

export const makeDocumentsService = Effect.gen(function* () {
  const sales = yield* SalesService
  const salesDocuments = yield* SalesDocumentService
  const procurement = yield* ProcurementService
  const purchasing = yield* PurchaseDocumentService
  const billing = yield* BillingService
  const settlement = yield* SettlementService
  const stock = yield* StockKeepingService

  const billingNode = (document: BillingDocumentType): FlowNode => {
    const type = `billing.${document.kind}` as const

    return {
      type,
      id: document.id,
      number: document.number,
      state: billingState(type, document.openAmount),
      amount: document.total,
      date: document.invoiceDate,
    }
  }

  const chainOf = Effect.fn("DocumentsService.chain")(function* (
    input: Schema.Codec.Encoded<typeof ChainInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ChainInput)(input)
    const scope = { principal: decoded.principal, tenantId: decoded.tenantId }

    const missing = new DocumentNotFound({
      tenantId: decoded.tenantId,
      documentType: decoded.documentType,
      documentId: decoded.documentId,
    })

    const orderLegalEntity = (orderId: string) =>
      salesDocuments.getFulfillment({ ...scope, orderId }).pipe(
        Effect.map((fulfillment): string | null => fulfillment.legalEntityId),
        Effect.catchTag("CustomerLegalEntityRequired", () => Effect.succeed(null)),
      )

    const orderRoot = Effect.fn("DocumentsService.orderRoot")(function* (orderId: string) {
      const order = yield* sales.getOrder({ ...scope, orderId })
      const legalEntityId = yield* orderLegalEntity(orderId)

      return {
        kind: order.quotationId === null ? "order" : "quotation",
        id: order.quotationId ?? order.id,
        legalEntityId,
      } satisfies Root
    })

    const purchaseOrderRoot = Effect.fn("DocumentsService.purchaseOrderRoot")(function* (
      purchaseOrderId: string,
    ) {
      yield* procurement.getPurchaseOrder({ ...scope, purchaseOrderId })

      const legalEntityId = yield* purchasing.getMatching({ ...scope, purchaseOrderId }).pipe(
        Effect.map((matching): string | null => matching.legalEntityId),
        Effect.catchTag("PartyRelationshipNotFound", () => Effect.succeed(null)),
        Effect.catchTag("PurchaseOrderNotFound", Effect.die),
      )

      return { kind: "purchase_order", id: purchaseOrderId, legalEntityId } satisfies Root
    })

    /** Traces a billing document, or the invoice a credit note credits, to its source. */
    const documentRoot = Effect.fn("DocumentsService.documentRoot")(function* (invoiceId: string) {
      const entry = yield* billing.getDocument({ ...scope, invoiceId })

      const base =
        entry.creditedInvoiceId === null
          ? entry
          : yield* billing.getDocument({ ...scope, invoiceId: entry.creditedInvoiceId })

      if (base.sourceType === "sales.order" && base.sourceId !== null) {
        return yield* orderRoot(base.sourceId)
      }

      return base.sourceType === "procurement.purchase_order" && base.sourceId !== null
        ? yield* purchaseOrderRoot(base.sourceId)
        : ({ kind: "document", id: base.id, legalEntityId: base.legalEntityId } satisfies Root)
    })

    const resolveRoot = Effect.fn("DocumentsService.resolveRoot")(function* () {
      switch (decoded.documentType) {
        case "sales.quotation": {
          const quotation = yield* salesDocuments.getQuotation({
            ...scope,
            quotationId: decoded.documentId,
          })

          return {
            kind: "quotation",
            id: quotation.id,
            legalEntityId: quotation.legalEntityId,
          } satisfies Root
        }

        case "sales.order":
          return yield* orderRoot(decoded.documentId)
        case "procurement.purchase_order":
          return yield* purchaseOrderRoot(decoded.documentId)
        case "billing.document":
          return yield* documentRoot(decoded.documentId)
      }
    })

    /** A document with the credit notes raised against it and the payments that settle it. */
    const settledDocument = Effect.fn("DocumentsService.settledDocument")(function* (
      document: BillingDocumentType,
    ) {
      const legal = { ...scope, legalEntityId: document.legalEntityId }
      const credits = yield* billing.listDocuments({ ...legal, creditedInvoiceId: document.id })
      const payments = yield* settlement.listPayments({ ...legal, invoiceId: document.id })

      return [
        billingNode(document),
        ...credits.map(billingNode),
        ...payments.map((payment): FlowNode => ({
          type: "settlement.payment",
          id: payment.id,
          number: payment.number,
          state: paymentState(payment.unallocatedAmount),
          amount: payment.amount,
          date: payment.paymentDate,
        })),
      ]
    })

    const documentsOf = Effect.fn("DocumentsService.documentsOf")(function* (
      side: "receivable" | "payable",
      sourceId: string,
      legalEntityId: string | null,
    ) {
      if (legalEntityId === null) return []

      const documents = yield* billing.listDocuments({ ...scope, legalEntityId, side, sourceId })

      return (yield* Effect.forEach(documents, settledDocument)).flat()
    })

    const orderNodes = Effect.fn("DocumentsService.orderNodes")(function* (
      orderId: string,
      legalEntityId: string | null,
    ) {
      const order = yield* sales
        .getOrder({ ...scope, orderId })
        .pipe(Effect.catchTag("SalesOrderNotFound", Effect.die))

      const deliveries = yield* salesDocuments.listDeliveries({ ...scope, orderId }).pipe(
        Effect.catchTags({
          SalesOrderNotFound: Effect.die,
          // Without a legal entity nothing could have been delivered or billed yet.
          CustomerLegalEntityRequired: () => Effect.succeed([]),
        }),
      )

      return [
        {
          type: "sales.order",
          id: order.id,
          number: order.number,
          state: order.status,
          amount: order.total,
          date: instantDate(order.confirmedAt),
        },
        ...deliveries.map((delivery): FlowNode => ({
          type: "sales.delivery",
          id: delivery.id,
          number: delivery.number,
          state: "delivered",
          amount: null,
          date: delivery.deliveryDate,
        })),
        ...(yield* documentsOf("receivable", order.id, legalEntityId)),
      ] satisfies ReadonlyArray<FlowNode>
    })

    const purchaseOrderNodes = Effect.fn("DocumentsService.purchaseOrderNodes")(function* (
      purchaseOrderId: string,
      legalEntityId: string | null,
    ) {
      const order = yield* procurement
        .getPurchaseOrder({ ...scope, purchaseOrderId })
        .pipe(Effect.catchTag("PurchaseOrderNotFound", Effect.die))

      const receipts = yield* procurement.listPurchaseReceipts({ ...scope, purchaseOrderId })
      const returns = yield* purchasing.listPurchaseReturns({ ...scope, purchaseOrderId })

      return [
        {
          type: "procurement.purchase_order",
          id: order.id,
          number: order.number,
          state: order.status,
          amount: order.total,
          date: instantDate(order.confirmedAt),
        },
        ...receipts.map((receipt): FlowNode => ({
          type: "procurement.receipt",
          id: receipt.id,
          number: null,
          state: "received",
          amount: null,
          date: instantDate(receipt.receivedAt),
        })),
        ...returns.map((purchaseReturn): FlowNode => ({
          type: "procurement.return",
          id: purchaseReturn.id,
          number: purchaseReturn.number,
          state: "returned",
          amount: null,
          date: purchaseReturn.returnDate,
        })),
        ...(yield* documentsOf("payable", order.id, legalEntityId)),
      ] satisfies ReadonlyArray<FlowNode>
    })

    const nodesOf = Effect.fn("DocumentsService.nodesOf")(function* (root: Root) {
      switch (root.kind) {
        case "order":
          return yield* orderNodes(root.id, root.legalEntityId)
        case "purchase_order":
          return yield* purchaseOrderNodes(root.id, root.legalEntityId)
        case "document": {
          const document = yield* billing
            .getDocument({ ...scope, invoiceId: root.id })
            .pipe(Effect.catchTag("BillingDocumentNotFound", Effect.die))

          return yield* settledDocument(document)
        }

        case "quotation": {
          const quotation = yield* salesDocuments
            .getQuotation({ ...scope, quotationId: root.id })
            .pipe(Effect.catchTag("QuotationNotFound", Effect.die))

          const orders = yield* sales.listOrders({ ...scope, quotationId: root.id })

          return [
            {
              type: "sales.quotation",
              id: quotation.id,
              number: quotation.number,
              state: quotation.status,
              amount: quotation.total,
              date: null,
            } satisfies FlowNode,
            ...(yield* Effect.forEach(orders, (order) =>
              orderNodes(order.id, quotation.legalEntityId),
            )).flat(),
          ]
        }
      }
    })

    const root = yield* resolveRoot().pipe(
      Effect.catchTags({
        SalesOrderNotFound: () => Effect.fail(missing),
        QuotationNotFound: () => Effect.fail(missing),
        PurchaseOrderNotFound: () => Effect.fail(missing),
        BillingDocumentNotFound: () => Effect.fail(missing),
      }),
    )

    return {
      legalEntityId: root.legalEntityId,
      nodes: arrangeChain(yield* nodesOf(root), decoded.documentId),
    }
  })

  const pipelineOf = Effect.fn("DocumentsService.pipeline")(function* (
    input: Schema.Codec.Encoded<typeof PipelineInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(PipelineInput)(input)
    const scope = { principal: decoded.principal, tenantId: decoded.tenantId }
    const owned = { ...scope, legalEntityId: decoded.legalEntityId }

    // One read per owner, then one for what Billing has billed of the lines they report.
    const sold = yield* salesDocuments.getPipelineFacts(owned)
    const bought = yield* purchasing.getPipelineFacts(owned)
    const billed = yield* billing.getPipelineFacts(owned)

    const billedBy = (side: "receivable" | "payable", lineIds: ReadonlyArray<string>) =>
      billing
        .billedQuantities({ ...scope, side, sourceLineIds: lineIds })
        .pipe(
          Effect.map(
            (rows) => new Map(rows.map((row) => [row.sourceLineId, BigInt(row.quantity)])),
          ),
        )

    const invoiced = yield* billedBy(
      "receivable",
      sold.delivered.flatMap((order) => order.lines.map((line) => line.orderLineId)),
    )

    const billedPurchases = yield* billedBy(
      "payable",
      bought.received.flatMap((order) => order.lines.map((line) => line.purchaseOrderLineId)),
    )

    return {
      legalEntityId: decoded.legalEntityId,
      receivable: [
        { stage: "quotation", ...sold.quotations },
        { stage: "order", ...sold.orders },
        {
          stage: "delivered",
          ...unbilledStage(
            sold.delivered.map((order) => ({
              firstDate: order.firstDeliveryDate,
              lines: order.lines.map((line) => ({
                lineId: line.orderLineId,
                quantity: line.delivered,
              })),
            })),
            invoiced,
          ),
        },
        { stage: "invoiced", ...billed.customerInvoiced },
        { stage: "paid", ...billed.customerPaid },
      ],
      payable: [
        { stage: "ordered", ...bought.ordered },
        {
          stage: "received",
          ...unbilledStage(
            bought.received.map((order) => ({
              firstDate: order.firstReceiptDate,
              lines: order.lines.map((line) => ({
                lineId: line.purchaseOrderLineId,
                quantity: line.receivedNetOfReturns,
              })),
            })),
            billedPurchases,
          ),
        },
        { stage: "billed", ...billed.supplierBilled },
        { stage: "paid", ...billed.supplierPaid },
      ],
    } satisfies Pipeline
  })

  const lookupOf = Effect.fn("DocumentsService.lookup")(function* (
    input: Schema.Codec.Encoded<typeof LookupInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(LookupInput)(input)

    const query = {
      principal: decoded.principal,
      tenantId: decoded.tenantId,
      number: decoded.number,
    }

    // An owner that denies the caller adds no candidate, so a search never shows what the caller
    // may not read; only a caller denied by every owner is told so.
    const nothingFound: ReadonlyArray<LookupCandidate> = []

    const owners: ReadonlyArray<Effect.Effect<ReadonlyArray<LookupCandidate>, CommonFailure>> = [
      salesDocuments.findByNumber(query),
      purchasing.findByNumber(query),
      billing.findByNumber(query),
      settlement.findByNumber(query),
    ]

    const found = yield* Effect.all(
      owners.map((owner) =>
        owner.pipe(
          Effect.map((candidates) => ({ candidates, denial: undefined })),
          Effect.catchTag("AuthorizationDenied", (denial) =>
            Effect.succeed({ candidates: nothingFound, denial }),
          ),
        ),
      ),
      { concurrency: "unbounded" },
    )

    const denials = found.flatMap((owner) => (owner.denial === undefined ? [] : [owner.denial]))

    if (denials.length === found.length) return yield* Effect.fail(denials[0]!)

    return {
      candidates: found
        .flatMap((owner) => owner.candidates)
        .toSorted(
          (left, right) =>
            left.type.localeCompare(right.type) ||
            left.legalEntityId.localeCompare(right.legalEntityId) ||
            left.id.localeCompare(right.id),
        ),
    } satisfies Lookup
  })

  const serialLookupOf = Effect.fn("DocumentsService.serialLookup")(function* (
    input: Schema.Codec.Encoded<typeof SerialLookupInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(SerialLookupInput)(input)
    const scope = { principal: decoded.principal, tenantId: decoded.tenantId }
    const units = yield* stock.lookupSerial({ ...scope, serial: decoded.serial })

    return yield* Effect.forEach(units, (unit) =>
      Effect.gen(function* () {
        const base = {
          itemId: unit.itemId,
          sku: unit.sku,
          itemName: unit.itemName,
          serial: unit.serial,
          status: unit.status,
          warehouseId: unit.warehouseId,
          warehouseName: unit.warehouseName,
          issuedBy: unit.issuedBy,
          deliveryNumber: null,
          deliveryDate: null,
          customerId: null,
          customerName: null,
        }

        if (unit.issuedBy?.type !== "sales.delivery") {
          return { ...base, delivery: "none" as const } satisfies SerialTrace
        }

        // The delivery and its customer are Sales' to show; a denial leaves them out.
        return yield* salesDocuments
          .getDeliverySummary({ ...scope, deliveryId: unit.issuedBy.id })
          .pipe(
            Effect.map((summary): SerialTrace =>
              summary === null
                ? { ...base, delivery: "none" }
                : {
                    ...base,
                    delivery: "shown",
                    deliveryNumber: summary.number,
                    deliveryDate: summary.deliveryDate,
                    customerId: summary.customerId,
                    customerName: summary.customerName,
                  },
            ),
            Effect.catchTag("AuthorizationDenied", () =>
              Effect.succeed<SerialTrace>({ ...base, delivery: "denied" }),
            ),
          )
      }),
    )
  })

  return {
    chain: chainOf,
    pipeline: pipelineOf,
    lookup: lookupOf,
    serialLookup: serialLookupOf,
    references: yield* makeReferences,
  } satisfies DocumentsService
})

export const DocumentsLive = Layer.effect(DocumentsService, makeDocumentsService)
