import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import {
  customers,
  deliveries,
  deliveryLines,
  orderLineClosings,
  orderLineDates,
  orderLines,
  orders,
} from "../../../../db/schema/sales.ts"
import { countPunctuality, Database, type DayKind } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  reachingCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { SalesCapabilities } from "./capabilities.ts"
import {
  type DeliveryPunctuality,
  DeliveryPunctualityInput,
  type OrderDateOperations,
} from "./order-dates-contract.ts"

const versions = { first: sql`asc`, last: sql`desc` }

/** The first or the last day of a kind that a line was given. */
const dayOf = (kind: DayKind, which: keyof typeof versions) => sql<string | null>`(
  select ${orderLineDates.dueOn} from ${orderLineDates}
  where ${orderLineDates.tenantId} = ${orderLines.tenantId}
    and ${orderLineDates.orderLineId} = ${orderLines.id}
    and ${orderLineDates.kind} = ${kind}
  order by ${orderLineDates.version} ${versions[which]}
  limit 1
)`

/**
 * Whether what was still owed on a day had been delivered by then. Units that were let go of by that day
 * are not owed; units let go of later were (SAL-REST-1).
 */
const completeBy = (day: ReturnType<typeof dayOf>) => sql<boolean>`(
  coalesce((
    select sum(${deliveryLines.quantity}) from ${deliveryLines}
    inner join ${deliveries} on ${deliveries.tenantId} = ${deliveryLines.tenantId}
      and ${deliveries.id} = ${deliveryLines.deliveryId}
    where ${deliveryLines.tenantId} = ${orderLines.tenantId}
      and ${deliveryLines.orderLineId} = ${orderLines.id}
      and ${deliveries.deliveryDate} <= ${day}
  ), 0) + coalesce((
    select ${orderLineClosings.quantity} from ${orderLineClosings}
    where ${orderLineClosings.tenantId} = ${orderLines.tenantId}
      and ${orderLineClosings.orderLineId} = ${orderLines.id}
      and (${orderLineClosings.createdAt} at time zone 'utc')::date <= ${day}
  ), 0) >= ${orderLines.quantity}
)`

/** How well deliveries kept the days that were promised for them (SAL-DATE-2). */
export const makeDeliveryPunctuality = Effect.gen(function* () {
  const database = yield* Database
  const reaching = reachingCommand(yield* AuthorizationService)

  const deliveryPunctuality = Effect.fn("SalesDocumentService.deliveryPunctuality")(function* (
    input: Schema.Codec.Encoded<typeof DeliveryPunctualityInput>,
  ) {
    const { decoded, require } = yield* reaching(
      DeliveryPunctualityInput,
      SalesCapabilities.orderRead,
    )(input)

    const { tenantId, legalEntityId, from, to } = decoded
    yield* require(legalEntityId)

    const first = dayOf("promised", "first")
    const asked = dayOf("requested", "last")

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            customerId: orders.customerId,
            customerName: customers.name,
            cancelled: sql<boolean>`${orders.status} = 'cancelled'`,
            onFirstDay: completeBy(first),
            onLastDay: completeBy(dayOf("promised", "last")),
            complete: completeBy(sql`'infinity'::date`),
            onAskedDay: sql<boolean | null>`case when ${asked} is not null
              then ${completeBy(asked)} end`,
          })
          .from(orderLines)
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
              eq(orders.tenantId, tenantId),
              eq(orders.legalEntityId, legalEntityId),
              inArray(orders.status, ["confirmed", "cancelled"]),
              isNotNull(orders.confirmedAt),
              sql`${first} between ${from}::date and ${to}::date`,
              // A day that is not over can still be kept.
              sql`${first} < (now() at time zone 'utc')::date`,
            ),
          )
          .orderBy(asc(customers.name), asc(orders.customerId)),
      "sales.punctuality.read",
    )

    return {
      total: countPunctuality(rows),
      customers: [...Map.groupBy(rows, (row) => row.customerId).values()].map((lines) => ({
        customerId: lines[0]!.customerId,
        customerName: lines[0]!.customerName,
        ...countPunctuality(lines),
      })),
    } satisfies DeliveryPunctuality
  })

  return { deliveryPunctuality } satisfies Pick<OrderDateOperations, "deliveryPunctuality">
})
