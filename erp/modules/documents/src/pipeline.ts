import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  formatSignedMinor,
  requireExactMajorToMinor,
} from "../../../../framework/foundation/mod.ts"
import { ExchangeRateService } from "../../accounting/mod.ts"
import { BillingService } from "../../billing/mod.ts"
import { PurchaseDocumentService, type PurchasePipelineFactsType } from "../../procurement/mod.ts"
import { SalesDocumentService, type SalesPipelineFactsType } from "../../sales/mod.ts"
import {
  type DocumentsService,
  type Pipeline,
  PipelineInput,
  type PipelineStage,
  type StageDocuments,
  StageDocumentsInput,
  type StageValue,
} from "./contract.ts"

/** The most lines Billing answers for in one read. */
const billedLinesPerRead = 5000

/** An order with what has been delivered, or received net of returns, of each of its lines. */
export type MovedOrder = {
  readonly id: string
  readonly firstDate: string
  readonly currency: string | null
  readonly lines: ReadonlyArray<{
    readonly lineId: string
    readonly quantity: string
    readonly unitPrice: string
  }>
}

type Staged = {
  readonly id: string
  readonly date: string | null
  readonly value: string
  readonly currency: string | null
}

/**
 * The orders that still have something to bill, the oldest first: any line whose quantity exceeds
 * what has been billed, worth that rest at the order's price. A fully billed order has left the stage.
 */
export const unbilledOrders = (
  orders: ReadonlyArray<MovedOrder>,
  billed: ReadonlyMap<string, bigint>,
): ReadonlyArray<Staged> =>
  orders
    .flatMap(({ id, firstDate, currency, lines }) => {
      const open = lines.flatMap((line) => {
        const rest = BigInt(line.quantity) - (billed.get(line.lineId) ?? 0n)

        return rest > 0n ? [rest * requireExactMajorToMinor(line.unitPrice, 2)] : []
      })

      if (open.length === 0) return []
      const value = open.reduce((total, worth) => total + worth, 0n)

      return [{ id, date: firstDate, value: formatSignedMinor(value, 2), currency }]
    })
    .toSorted((left, right) =>
      left.date === right.date
        ? left.id.localeCompare(right.id)
        : left.date.localeCompare(right.date),
    )

/** Adds up amounts per currency; one without a currency is in the legal entity's own. */
export const valuesByCurrency = (
  values: ReadonlyArray<StageValue>,
  own: string | null,
): ReadonlyArray<StageValue> => {
  const totals = new Map<string | null, bigint>()

  for (const { currency, amount } of values) {
    const key = currency ?? own
    totals.set(key, (totals.get(key) ?? 0n) + requireExactMajorToMinor(amount, 2))
  }

  return [...totals].map(([currency, total]) => ({ currency, amount: formatSignedMinor(total, 2) }))
}

/** The flow board (E3): what is at each stage, and the documents behind one. */
export const makePipeline = Effect.fnUntraced(function* (
  references: DocumentsService["references"],
) {
  const sales = yield* SalesDocumentService
  const purchasing = yield* PurchaseDocumentService
  const billing = yield* BillingService
  const currencies = yield* ExchangeRateService

  type Scope = Pick<Schema.Schema.Type<typeof PipelineInput>, "principal" | "tenantId">

  const ownCurrency = (scope: Scope, legalEntityId: string) =>
    currencies.legalEntityCurrencies({ ...scope, legalEntityIds: [legalEntityId] }).pipe(
      Effect.map((known) => known.get(legalEntityId) ?? null),
      Effect.catchTag("AuthorizationDenied", () => Effect.succeed(null)),
    )

  const unbilled = Effect.fnUntraced(function* (
    scope: Scope,
    side: "receivable" | "payable",
    orders: ReadonlyArray<MovedOrder>,
  ) {
    const lineIds = orders.flatMap((order) => order.lines.map((line) => line.lineId))

    const reads = Array.from(
      { length: Math.ceil(lineIds.length / billedLinesPerRead) },
      (_, page) =>
        billing.billedQuantities({
          ...scope,
          side,
          sourceLineIds: lineIds.slice(page * billedLinesPerRead, (page + 1) * billedLinesPerRead),
        }),
    )

    const billed = (yield* Effect.all(reads)).flat()

    return unbilledOrders(
      orders,
      new Map(billed.map((row) => [row.sourceLineId, BigInt(row.quantity)])),
    )
  })

  const pipeline = Effect.fn("DocumentsService.pipeline")(function* (
    input: Schema.Codec.Encoded<typeof PipelineInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(PipelineInput)(input)
    const scope = { principal: decoded.principal, tenantId: decoded.tenantId }
    const owned = { ...scope, legalEntityId: decoded.legalEntityId }

    // One read per owner, then one for what Billing has billed of the lines they report.
    const sold = yield* sales.getPipelineFacts(owned)
    const bought = yield* purchasing.getPipelineFacts(owned)
    const billed = yield* billing.getPipelineFacts(owned)
    const delivered = yield* unbilled(scope, "receivable", deliveredOrders(sold))
    const received = yield* unbilled(scope, "payable", receivedOrders(bought))
    const own = yield* ownCurrency(scope, decoded.legalEntityId)

    const ordersStage = (facts: Omit<PipelineStage, "stage">) => ({
      count: facts.count,
      oldestDate: facts.oldestDate,
      values: valuesByCurrency(facts.values, own),
    })

    const unbilledStage = (orders: ReadonlyArray<Staged>) =>
      ordersStage({
        count: orders.length,
        oldestDate: orders[0]?.date ?? null,
        values: orders.map((order) => ({ currency: order.currency, amount: order.value })),
      })

    const billedStage = (facts: (typeof billed)["customerPaid"]) =>
      ordersStage({
        count: facts.count,
        oldestDate: facts.oldestDate,
        values: facts.count === 0 ? [] : [{ currency: own, amount: facts.value }],
      })

    return {
      legalEntityId: decoded.legalEntityId,
      receivable: [
        { stage: "quotation", ...ordersStage(sold.quotations) },
        { stage: "order", ...ordersStage(sold.orders) },
        { stage: "delivered", ...unbilledStage(delivered) },
        { stage: "invoiced", ...billedStage(billed.customerInvoiced) },
        { stage: "paid", ...billedStage(billed.customerPaid) },
      ],
      payable: [
        { stage: "ordered", ...ordersStage(bought.ordered) },
        { stage: "received", ...unbilledStage(received) },
        { stage: "billed", ...billedStage(billed.supplierBilled) },
        { stage: "paid", ...billedStage(billed.supplierPaid) },
      ],
    } satisfies Pipeline
  })

  const stageDocuments = Effect.fn("DocumentsService.stageDocuments")(function* (
    input: Schema.Codec.Encoded<typeof StageDocumentsInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(StageDocumentsInput)(input)
    const { at, legalEntityId, limit = 50 } = decoded
    const scope = { principal: decoded.principal, tenantId: decoded.tenantId }
    const owned = { ...scope, legalEntityId }
    // One more than asked, to know whether there are more.
    const page = { ...owned, limit: limit + 1 }

    const billedAt = (kind: "customer_invoice" | "supplier_bill", open: boolean) =>
      billing
        .listStage({ ...page, kind, open })
        .pipe(Effect.map((rows) => rows.map((row): Staged => ({ ...row, currency: null }))))

    const receivable = {
      quotation: {
        type: "sales.quotation",
        read: sales.listStage({ ...page, stage: "quotation" }),
      },
      order: { type: "sales.order", read: sales.listStage({ ...page, stage: "order" }) },
      delivered: {
        type: "sales.order",
        read: sales
          .getPipelineFacts(owned)
          .pipe(Effect.flatMap((facts) => unbilled(scope, "receivable", deliveredOrders(facts)))),
      },
      invoiced: { type: "billing.customer_invoice", read: billedAt("customer_invoice", true) },
      paid: { type: "billing.customer_invoice", read: billedAt("customer_invoice", false) },
    }

    const payable = {
      ordered: { type: "procurement.purchase_order", read: purchasing.listOrdered(page) },
      received: {
        type: "procurement.purchase_order",
        read: purchasing
          .getPipelineFacts(owned)
          .pipe(Effect.flatMap((facts) => unbilled(scope, "payable", receivedOrders(facts)))),
      },
      billed: { type: "billing.supplier_bill", read: billedAt("supplier_bill", true) },
      paid: { type: "billing.supplier_bill", read: billedAt("supplier_bill", false) },
    }

    const { type, read } = at.side === "receivable" ? receivable[at.stage] : payable[at.stage]
    const rows = yield* read
    const shown = rows.slice(0, limit)

    if (shown.length === 0) return { documents: [], more: false } satisfies StageDocuments
    const own = yield* ownCurrency(scope, legalEntityId)

    // One answer per reference, in the order asked.
    const named = yield* references({
      ...scope,
      references: shown.map(({ id }) => ({ type, id })),
    })

    return {
      documents: shown.map((row, index) => ({
        date: row.date,
        value: { currency: row.currency ?? own, amount: row.value },
        reference: named[index]!,
      })),
      more: rows.length > limit,
    } satisfies StageDocuments
  })

  return { pipeline, stageDocuments }
})

const deliveredOrders = (facts: SalesPipelineFactsType): ReadonlyArray<MovedOrder> =>
  facts.delivered.map((order) => ({
    id: order.orderId,
    firstDate: order.firstDeliveryDate,
    currency: order.currency,
    lines: order.lines.map((line) => ({
      lineId: line.orderLineId,
      quantity: line.delivered,
      unitPrice: line.unitPrice,
    })),
  }))

const receivedOrders = (facts: PurchasePipelineFactsType): ReadonlyArray<MovedOrder> =>
  facts.received.map((order) => ({
    id: order.purchaseOrderId,
    firstDate: order.firstReceiptDate,
    currency: null,
    lines: order.lines.map((line) => ({
      lineId: line.purchaseOrderLineId,
      quantity: line.receivedNetOfReturns,
      unitPrice: line.unitPrice,
    })),
  }))
