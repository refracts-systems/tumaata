import { and, eq, inArray, sql } from "drizzle-orm"

import {
  customerReturnLines,
  customerReturnReceiptLines,
  customerReturnReceipts,
  customerReturns,
  deliveries,
  deliveryLines,
  deliveryProofLines,
  orderLines,
  orders,
} from "../../../../db/schema/sales.ts"
import type { DrizzleTransaction } from "../../../../framework/foundation/mod.ts"
import { closedUnits } from "./order-rest.ts"

/**
 * What a sale owes each side, per order line (ADR-0200). Every figure is a sum of documents:
 * deliveries, their proofs, and returns. Nothing here is stored.
 */

export type ReturnLineFacts = {
  readonly origin: "difference" | "customer"
  readonly status: "requested" | "accepted" | "closed" | "cancelled"
  readonly resolution: "credit" | "replace" | "none"
  readonly goodsBack: boolean
  readonly quantity: bigint
  /** What came back into a warehouse. */
  readonly arrived: bigint
}

/** The units a return line settles now: goods that have to come back count once they are here. */
export const settledUnits = (line: ReturnLineFacts) => {
  if (line.status !== "accepted" && line.status !== "closed") return 0n

  return line.goodsBack ? line.arrived : line.quantity
}

/** The units a return line keeps from being returned again. */
export const claimedUnits = (line: ReturnLineFacts) => {
  if (line.status === "cancelled") return 0n

  return line.status === "closed" ? settledUnits(line) : line.quantity
}

const total = (values: ReadonlyArray<bigint>) => values.reduce((sum, value) => sum + value, 0n)

const difference = (line: ReturnLineFacts) => line.origin === "difference"

/** A request the seller refused: the customer keeps the goods and gets nothing. */
const refused = (line: ReturnLineFacts) => line.origin === "customer" && line.resolution === "none"

/** One line of one delivery, with its proof when there is one. */
export type DeliveredLineFacts = {
  readonly orderLineId: string
  readonly deliveryId: string
  readonly delivered: bigint
  readonly received: bigint | null
  readonly returns: ReadonlyArray<ReturnLineFacts>
}

/** Units the proof missed that turned out to be received after all. */
const foundLater = (line: DeliveredLineFacts) =>
  total(
    line.returns
      .filter((returned) => difference(returned) && returned.resolution === "none")
      .map(settledUnits),
  )

/** What the customer has, as far as the proof says; without one, what was delivered. */
export const receivedUnits = (line: DeliveredLineFacts) =>
  line.received === null ? line.delivered : line.received + foundLater(line)

/** The units a customer can still ask to return. */
export const returnableUnits = (line: DeliveredLineFacts) =>
  receivedUnits(line) -
  total(
    line.returns
      .filter((returned) => !difference(returned) && !refused(returned))
      .map(claimedUnits),
  )

/** The units missing in the proof that nobody has decided about. */
export const unresolvedUnits = (line: DeliveredLineFacts) =>
  line.received === null
    ? 0n
    : line.delivered - line.received - total(line.returns.filter(difference).map(claimedUnits))

export type OrderLineObligation = {
  readonly delivered: bigint
  /** Received by the proofs; units without a proof are not counted. */
  readonly proven: bigint
  /** Delivered units that the customer gets again. */
  readonly reopened: bigint
  /** Delivered units that the customer does not pay for. */
  readonly released: bigint
  /** What may be invoiced, whether or not it is yet. */
  readonly chargeable: bigint
}

/** The obligation of one order line from its deliveries (SAL-OBL-1). */
export const obligationOf = (
  basis: "delivery" | "proof",
  lines: ReadonlyArray<DeliveredLineFacts>,
): OrderLineObligation => {
  const returns = lines.flatMap((line) => line.returns)

  const settledAs = (resolution: "credit" | "replace", from = returns) =>
    total(from.filter((line) => line.resolution === resolution).map(settledUnits))

  const delivered = total(lines.map((line) => line.delivered))
  const reopened = settledAs("replace")
  const released = settledAs("credit")

  const proven = total(lines.map((line) => (line.received === null ? 0n : receivedUnits(line))))

  // Units missing in a proof were never in `proven`, so only what the customer sent back is taken off.
  const sentBack = returns.filter((line) => !difference(line))

  return {
    delivered,
    proven,
    reopened,
    released,
    chargeable:
      basis === "proof"
        ? proven - settledAs("replace", sentBack) - settledAs("credit", sentBack)
        : delivered - reopened - released,
  }
}

/** The units of a return line that came back, up to a day when one is given. */
const arrivedUnits = (asOf?: string) => sql<string>`coalesce((
  select sum(${customerReturnReceiptLines.quantity}) from ${customerReturnReceiptLines}
  join ${customerReturnReceipts} on ${customerReturnReceipts.tenantId} = ${customerReturnReceiptLines.tenantId}
    and ${customerReturnReceipts.id} = ${customerReturnReceiptLines.receiptId}
  where ${customerReturnReceiptLines.tenantId} = ${customerReturnLines.tenantId}
    and ${customerReturnReceiptLines.returnId} = ${customerReturnLines.returnId}
    and ${customerReturnReceiptLines.orderLineId} = ${customerReturnLines.orderLineId}
    ${asOf === undefined ? sql`` : sql`and ${customerReturnReceipts.receivedOn} <= ${asOf}`}
), 0)`

/**
 * The settled units of the returns of an order line with one resolution, for a query over
 * `orderLines`: the same rule as `settledUnits`, where a report reads too many orders for it.
 */
export const settledFor = (
  orderLine: typeof orderLines,
  resolution: "credit" | "replace",
  asOf?: string,
) => sql<string>`coalesce((
  select sum(case when ${customerReturnLines.goodsBack} then ${arrivedUnits(asOf)}
    else ${customerReturnLines.quantity} end)
  from ${customerReturnLines}
  join ${customerReturns} on ${customerReturns.tenantId} = ${customerReturnLines.tenantId}
    and ${customerReturns.id} = ${customerReturnLines.returnId}
  where ${customerReturnLines.tenantId} = ${orderLine.tenantId}
    and ${customerReturnLines.orderLineId} = ${orderLine.id}
    and ${customerReturnLines.resolution} = ${resolution}
    and ${customerReturns.status} in ('accepted', 'closed')
    ${asOf === undefined ? sql`` : sql`and ${customerReturns.acceptedOn} <= ${asOf}`}
), 0)`

/** The total of an order less the units its customer does not pay for or get any more, for a query over `orders`. */
export const orderValue = sql<string>`(${orders.total} - coalesce((
  select sum(${orderLines.unitPrice} * (${settledFor(orderLines, "credit")} + ${closedUnits}))
  from ${orderLines}
  where ${orderLines.tenantId} = ${orders.tenantId} and ${orderLines.orderId} = ${orders.id}
), 0))::numeric(24,2)::text`

/** Every delivered line of these orders with its proof and its returns. */
export const readDeliveredLines = async (
  tx: DrizzleTransaction,
  tenantId: string,
  orderIds: ReadonlyArray<string>,
): Promise<ReadonlyArray<DeliveredLineFacts & { readonly orderId: string }>> => {
  if (orderIds.length === 0) return []

  const delivered = await tx
    .select({
      orderId: deliveryLines.orderId,
      deliveryId: deliveryLines.deliveryId,
      orderLineId: deliveryLines.orderLineId,
      delivered: deliveryLines.quantity,
      received: deliveryProofLines.received,
    })
    .from(deliveryLines)
    .innerJoin(
      deliveries,
      and(
        eq(deliveries.tenantId, deliveryLines.tenantId),
        eq(deliveries.id, deliveryLines.deliveryId),
      ),
    )
    .leftJoin(
      deliveryProofLines,
      and(
        eq(deliveryProofLines.tenantId, deliveryLines.tenantId),
        eq(deliveryProofLines.deliveryId, deliveryLines.deliveryId),
        eq(deliveryProofLines.orderLineId, deliveryLines.orderLineId),
      ),
    )
    .where(and(eq(deliveryLines.tenantId, tenantId), inArray(deliveryLines.orderId, [...orderIds])))
    // The oldest delivery first: what was invoiced is taken from it first.
    .orderBy(deliveries.deliveryDate, deliveries.number, deliveryLines.id)

  const returned = await tx
    .select({
      deliveryId: customerReturnLines.deliveryId,
      orderLineId: customerReturnLines.orderLineId,
      origin: customerReturns.origin,
      status: customerReturns.status,
      resolution: customerReturnLines.resolution,
      goodsBack: customerReturnLines.goodsBack,
      quantity: customerReturnLines.quantity,
      arrived: arrivedUnits(),
    })
    .from(customerReturnLines)
    .innerJoin(
      customerReturns,
      and(
        eq(customerReturns.tenantId, customerReturnLines.tenantId),
        eq(customerReturns.id, customerReturnLines.returnId),
      ),
    )
    .where(
      and(eq(customerReturns.tenantId, tenantId), inArray(customerReturns.orderId, [...orderIds])),
    )

  const byLine = Map.groupBy(returned, (row) => `${row.deliveryId}:${row.orderLineId}`)

  return delivered.map((row) => ({
    orderId: row.orderId,
    deliveryId: row.deliveryId,
    orderLineId: row.orderLineId,
    delivered: BigInt(row.delivered),
    received: row.received === null ? null : BigInt(row.received),
    returns: (byLine.get(`${row.deliveryId}:${row.orderLineId}`) ?? []).map((line) => ({
      origin: line.origin,
      status: line.status,
      resolution: line.resolution,
      goodsBack: line.goodsBack,
      quantity: BigInt(line.quantity),
      arrived: BigInt(line.arrived),
    })),
  }))
}

/** The obligations of the lines of these orders; a line without a delivery is not in the map. */
export const readObligations = async (
  tx: DrizzleTransaction,
  tenantId: string,
  orderIds: ReadonlyArray<string>,
): Promise<ReadonlyMap<string, OrderLineObligation>> => {
  if (orderIds.length === 0) return new Map()

  const bases = new Map(
    (
      await tx
        .select({ id: orders.id, basis: orders.invoiceBasis })
        .from(orders)
        .where(and(eq(orders.tenantId, tenantId), inArray(orders.id, [...orderIds])))
    ).map((row) => [row.id, row.basis]),
  )

  const lines = Map.groupBy(
    await readDeliveredLines(tx, tenantId, orderIds),
    (line) => line.orderLineId,
  )

  return new Map(
    [...lines].map(([orderLineId, delivered]) => [
      orderLineId,
      obligationOf(bases.get(delivered[0]!.orderId) ?? "delivery", delivered),
    ]),
  )
}
