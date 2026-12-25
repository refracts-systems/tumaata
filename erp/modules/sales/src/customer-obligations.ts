import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import {
  customers,
  orderAdvanceRequests,
  orderLineDates,
  orderLines,
  orders,
} from "../../../../db/schema/sales.ts"
import { Database, type DrizzleTransaction } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  reachingCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { requestOf } from "./advances.ts"
import { SalesCapabilities } from "./capabilities.ts"
import {
  type CustomerObligationOperations,
  type CustomerObligations,
  CustomerObligationsInput,
} from "./customer-obligations-contract.ts"
import { CustomerNotFound } from "./errors.ts"
import { obligationOf, readDeliveredLines, unresolvedUnits } from "./obligations.ts"
import { openUnits } from "./order-dates.ts"
import { openReturns } from "./returns.ts"

type Order = CustomerObligations["orders"][number]

/** The latest promised day of a line, for a query over `orderLines`. */
const promisedOn = sql<string | null>`(
  select ${orderLineDates.dueOn}::text from ${orderLineDates}
  where ${orderLineDates.tenantId} = ${orderLines.tenantId}
    and ${orderLineDates.orderLineId} = ${orderLines.id}
    and ${orderLineDates.kind} = 'promised'
  order by ${orderLineDates.version} desc limit 1
)`

/** The lines of these orders with what each still owes, by order. */
const readLines = async (
  tx: DrizzleTransaction,
  tenantId: string,
  bases: ReadonlyMap<string, Order["invoiceBasis"]>,
) => {
  const orderIds = [...bases.keys()]

  const lines = await tx
    .select({
      orderId: orderLines.orderId,
      orderLineId: orderLines.id,
      productId: orderLines.itemId,
      unitPrice: orderLines.unitPrice,
      ordered: orderLines.quantity,
      toDeliver: sql<string>`${openUnits}::text`,
      promisedOn,
    })
    .from(orderLines)
    .where(and(eq(orderLines.tenantId, tenantId), inArray(orderLines.orderId, orderIds)))
    .orderBy(asc(orderLines.createdAt), asc(orderLines.id))

  const delivered = Map.groupBy(
    await readDeliveredLines(tx, tenantId, orderIds),
    ({ orderLineId }) => orderLineId,
  )

  return Map.groupBy(
    lines.map((line) => {
      const parts = delivered.get(line.orderLineId) ?? []
      const basis = bases.get(line.orderId)!
      const unproven = parts.filter(({ received }) => received === null)

      return {
        ...line,
        toProve: basis === "proof" ? unproven.reduce((sum, part) => sum + part.delivered, 0n) : 0n,
        unresolved: parts.reduce((sum, part) => sum + unresolvedUnits(part), 0n),
        chargeable: obligationOf(basis, parts).chargeable,
      }
    }),
    ({ orderId }) => orderId,
  )
}

/** What each order of a customer still owes either side (SAL-OBL-2). Nothing here is stored. */
export const makeCustomerObligations = Effect.gen(function* () {
  const database = yield* Database
  const reaching = reachingCommand(yield* AuthorizationService)

  const listCustomerObligations = Effect.fn("SalesDocumentService.listCustomerObligations")(
    function* (input: Schema.Codec.Encoded<typeof CustomerObligationsInput>) {
      const { decoded, require } = yield* reaching(
        CustomerObligationsInput,
        SalesCapabilities.orderRead,
      )(input)

      const { tenantId, legalEntityId, customerId } = decoded
      yield* require(legalEntityId)

      const found = yield* database.transaction(async (tx) => {
        const [customer] = await tx
          .select({ partyId: customers.partyId })
          .from(customers)
          .where(
            and(
              eq(customers.tenantId, tenantId),
              eq(customers.id, customerId),
              eq(customers.legalEntityId, legalEntityId),
            ),
          )

        if (customer === undefined) return undefined

        const confirmed = await tx
          .select({
            orderId: orders.id,
            number: orders.number,
            currency: orders.currency,
            invoiceBasis: orders.invoiceBasis,
          })
          .from(orders)
          .where(
            and(
              eq(orders.tenantId, tenantId),
              eq(orders.customerId, customerId),
              eq(orders.status, "confirmed"),
            ),
          )
          .orderBy(asc(orders.confirmedAt), asc(orders.id))

        const orderIds = confirmed.map(({ orderId }) => orderId)

        if (orderIds.length === 0) return { ...customer, orders: [], returns: [] }

        const lines = await readLines(
          tx,
          tenantId,
          new Map(confirmed.map((order) => [order.orderId, order.invoiceBasis])),
        )

        const asked = Map.groupBy(
          await tx
            .select()
            .from(orderAdvanceRequests)
            .where(
              and(
                eq(orderAdvanceRequests.tenantId, tenantId),
                inArray(orderAdvanceRequests.orderId, orderIds),
                isNull(orderAdvanceRequests.cancelledAt),
              ),
            )
            .orderBy(asc(orderAdvanceRequests.dueOn), asc(orderAdvanceRequests.id)),
          ({ orderId }) => orderId,
        )

        return {
          ...customer,
          orders: confirmed.map((order) => ({
            ...order,
            lines: (lines.get(order.orderId) ?? []).map(
              ({ orderId: _order, toProve, unresolved, chargeable, ...line }) => ({
                ...line,
                toProve: toProve.toString(),
                unresolved: unresolved.toString(),
                chargeable: chargeable.toString(),
              }),
            ),
            advanceRequests: (asked.get(order.orderId) ?? []).map(requestOf),
          })),
          returns: await openReturns(tx, tenantId, legalEntityId, orderIds),
        }
      }, "sales.customer.obligations")

      if (found === undefined) {
        return yield* Effect.fail(new CustomerNotFound({ tenantId, customerId }))
      }

      return { customerId, ...found } satisfies CustomerObligations
    },
  )

  return { listCustomerObligations } satisfies CustomerObligationOperations
})
