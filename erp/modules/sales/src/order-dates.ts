import { and, asc, eq, lte, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import {
  customers,
  deliveryLines,
  orderLineDates,
  orderLines,
  orders,
} from "../../../../db/schema/sales.ts"
import { Database } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  reachingCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { SalesCapabilities } from "./capabilities.ts"
import { OrderDateReasonRequired, OrderLineNotFound, SalesOrderInvalidState } from "./errors.ts"
import { settledFor } from "./obligations.ts"
import {
  type DueDelivery,
  DueDeliveriesInput,
  type OrderDateOperations,
  type OrderDates,
  OrderDatesInput,
  RecordOrderDateInput,
} from "./order-dates-contract.ts"
import { holdOrder, requireReadableOrder } from "./order-scope.ts"

type Line = OrderDates["lines"][number]

/** What is still to be delivered of a line: what was ordered, and what is delivered again. */
const openUnits = sql<string>`(${orderLines.quantity} + ${settledFor(orderLines, "replace")} - coalesce((
  select sum(${deliveryLines.quantity}) from ${deliveryLines}
  where ${deliveryLines.tenantId} = ${orderLines.tenantId}
    and ${deliveryLines.orderLineId} = ${orderLines.id}
), 0))`

const isCurrent = sql`${orderLineDates.version} = (
  select max(newest.version) from ${orderLineDates} newest
  where newest.tenant_id = ${orderLineDates.tenantId}
    and newest.order_line_id = ${orderLineDates.orderLineId}
    and newest.kind = ${orderLineDates.kind}
)`

const latest = (history: Line["history"], kind: "requested" | "promised") =>
  history.findLast((date) => date.kind === kind)?.dueOn ?? null

/** The days a customer asked for and the days that were promised, per order line (SAL-DATE-1). */
export const makeOrderDates = Effect.gen(function* () {
  const database = yield* Database
  const reaching = reachingCommand(yield* AuthorizationService)

  const readDates = (tenantId: string, orderId: string) =>
    database.transaction(async (tx) => {
      const lines = await tx
        .select({
          orderLineId: orderLines.id,
          productId: orderLines.itemId,
          quantity: orderLines.quantity,
        })
        .from(orderLines)
        .where(and(eq(orderLines.tenantId, tenantId), eq(orderLines.orderId, orderId)))
        .orderBy(asc(orderLines.createdAt), asc(orderLines.id))

      const dates = await tx
        .select({
          orderLineId: orderLineDates.orderLineId,
          kind: orderLineDates.kind,
          dueOn: orderLineDates.dueOn,
          reason: orderLineDates.reason,
          recordedBy: orderLineDates.recordedBy,
          createdAt: orderLineDates.createdAt,
        })
        .from(orderLineDates)
        .innerJoin(
          orderLines,
          and(
            eq(orderLines.tenantId, orderLineDates.tenantId),
            eq(orderLines.id, orderLineDates.orderLineId),
          ),
        )
        .where(and(eq(orderLines.tenantId, tenantId), eq(orderLines.orderId, orderId)))
        .orderBy(asc(orderLineDates.createdAt), asc(orderLineDates.version))

      const byLine = Map.groupBy(dates, (date) => date.orderLineId)

      return lines.map((line): Line => {
        const history = (byLine.get(line.orderLineId) ?? []).map(
          ({ orderLineId: _line, createdAt, ...date }) => ({
            ...date,
            recordedAt: createdAt.toISOString(),
          }),
        )

        return {
          ...line,
          requestedOn: latest(history, "requested"),
          promisedOn: latest(history, "promised"),
          history,
        }
      })
    }, "sales.order_date.read")

  /** The lines the command is about; an id that is not on the order refuses it. */
  const linesOf = Effect.fnUntraced(function* (
    { tenantId, orderId, orderLineIds }: Schema.Schema.Type<typeof RecordOrderDateInput>,
    lines: ReadonlyArray<Line>,
  ) {
    if (orderLineIds === undefined) return lines
    const known = new Set(lines.map(({ orderLineId }) => orderLineId))
    const unknown = orderLineIds.find((orderLineId) => !known.has(orderLineId))

    if (unknown !== undefined) {
      return yield* Effect.fail(new OrderLineNotFound({ tenantId, orderId, orderLineId: unknown }))
    }

    return lines.filter(({ orderLineId }) => orderLineIds.includes(orderLineId))
  })

  const recordOrderDate = Effect.fn("SalesDocumentService.recordOrderDate")(function* (
    input: Schema.Codec.Encoded<typeof RecordOrderDateInput>,
  ) {
    const { decoded, require } = yield* reaching(
      RecordOrderDateInput,
      SalesCapabilities.orderDateRecord,
    )(input)

    const { tenantId, orderId, kind, dueOn, reason } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        // Holding the order makes two people who change its days wait for each other.
        const order = yield* holdOrder(database, tenantId, orderId)
        yield* require(order.legalEntityId)

        if (order.status === "cancelled") {
          return yield* Effect.fail(
            new SalesOrderInvalidState({ tenantId, orderId, status: order.status }),
          )
        }

        const named = yield* linesOf(decoded, yield* readDates(tenantId, orderId))
        const changed = named.filter(({ history }) => latest(history, kind) !== dueOn)
        const dated = changed.find(({ history }) => latest(history, kind) !== null)

        if (dated !== undefined && reason === undefined) {
          return yield* Effect.fail(
            new OrderDateReasonRequired({ tenantId, orderId, orderLineId: dated.orderLineId }),
          )
        }

        if (changed.length > 0) {
          yield* database.query(
            (db) =>
              db.insert(orderLineDates).values(
                changed.map(({ orderLineId, history }) => ({
                  tenantId,
                  orderLineId,
                  kind,
                  version: history.filter((date) => date.kind === kind).length + 1,
                  dueOn,
                  reason: reason ?? null,
                  recordedBy: decoded.principal.userAccountId,
                })),
              ),
            "sales.order_date.insert",
          )
        }

        return { orderId, lines: yield* readDates(tenantId, orderId) } satisfies OrderDates
      }),
      "sales.order_date.atomic",
    )
  })

  const getOrderDates = Effect.fn("SalesDocumentService.getOrderDates")(function* (
    input: Schema.Codec.Encoded<typeof OrderDatesInput>,
  ) {
    const { decoded, within } = yield* reaching(OrderDatesInput, SalesCapabilities.orderRead)(input)

    const { tenantId, orderId } = decoded

    yield* requireReadableOrder(database, { tenantId, orderId, within })

    return { orderId, lines: yield* readDates(tenantId, orderId) } satisfies OrderDates
  })

  const listDueDeliveries = Effect.fn("SalesDocumentService.listDueDeliveries")(function* (
    input: Schema.Codec.Encoded<typeof DueDeliveriesInput>,
  ) {
    const { decoded, require } = yield* reaching(
      DueDeliveriesInput,
      SalesCapabilities.orderRead,
    )(input)

    const { tenantId, legalEntityId, until } = decoded
    yield* require(legalEntityId)

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            orderId: orders.id,
            number: orders.number,
            customerId: orders.customerId,
            customerName: customers.name,
            orderLineId: orderLines.id,
            productId: orderLines.itemId,
            open: sql<string>`${openUnits}::text`,
            promisedOn: orderLineDates.dueOn,
            promisedBy: orderLineDates.recordedBy,
          })
          .from(orderLineDates)
          .innerJoin(
            orderLines,
            and(
              eq(orderLines.tenantId, orderLineDates.tenantId),
              eq(orderLines.id, orderLineDates.orderLineId),
            ),
          )
          .innerJoin(
            orders,
            and(eq(orders.tenantId, orderLines.tenantId), eq(orders.id, orderLines.orderId)),
          )
          .innerJoin(
            customers,
            and(eq(customers.tenantId, orders.tenantId), eq(customers.id, orders.customerId)),
          )
          .where(
            and(
              eq(orderLineDates.tenantId, tenantId),
              eq(orderLineDates.kind, "promised"),
              lte(orderLineDates.dueOn, until),
              isCurrent,
              eq(orders.legalEntityId, legalEntityId),
              eq(orders.status, "confirmed"),
              sql`${openUnits} > 0`,
            ),
          )
          // Not cut: a detector resolves what is not in the list (ADR-0211).
          .orderBy(asc(orderLineDates.dueOn), asc(orders.number), asc(orderLines.id)),
      "sales.order_date.due",
    )

    return [...Map.groupBy(rows, (row) => row.orderId).values()].map((lines): DueDelivery => {
      const { orderId, number, customerId, customerName, promisedOn, promisedBy } = lines[0]!

      return {
        orderId,
        number,
        customerId,
        customerName,
        promisedOn,
        promisedBy,
        lines: lines.map((line) => ({
          orderLineId: line.orderLineId,
          productId: line.productId,
          open: line.open,
          promisedOn: line.promisedOn,
        })),
      }
    })
  })

  return { recordOrderDate, getOrderDates, listDueDeliveries } satisfies OrderDateOperations
})
