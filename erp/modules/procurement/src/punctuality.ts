import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import {
  purchaseOrderLineClosings,
  purchaseOrderLineDates,
  purchaseOrderLines,
  purchaseOrders,
  purchaseReceiptLines,
  purchaseReceipts,
} from "../../../../db/schema/procurement.ts"
import { countPunctuality, Database } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  reachingCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { ProcurementCapabilities } from "./capabilities.ts"
import {
  type ArrivalPunctuality,
  ArrivalPunctualityInput,
  type PurchaseDateOperations,
} from "./order-dates-contract.ts"

const versions = { first: sql`asc`, last: sql`desc` }

/**
 * The first or the last day a line was expected: what the supplier promised, or else what we asked for,
 * so that a supplier who never answers is measured as well.
 */
const expected = (which: keyof typeof versions) => sql<string | null>`(
  select ${purchaseOrderLineDates.dueOn} from ${purchaseOrderLineDates}
  where ${purchaseOrderLineDates.tenantId} = ${purchaseOrderLines.tenantId}
    and ${purchaseOrderLineDates.purchaseOrderLineId} = ${purchaseOrderLines.id}
  order by ${purchaseOrderLineDates.kind} = 'promised' desc, ${purchaseOrderLineDates.version} ${versions[which]}
  limit 1
)`

/** The day we asked for, as it was last. */
const asked = sql<string | null>`(
  select ${purchaseOrderLineDates.dueOn} from ${purchaseOrderLineDates}
  where ${purchaseOrderLineDates.tenantId} = ${purchaseOrderLines.tenantId}
    and ${purchaseOrderLineDates.purchaseOrderLineId} = ${purchaseOrderLines.id}
    and ${purchaseOrderLineDates.kind} = 'requested'
  order by ${purchaseOrderLineDates.version} desc
  limit 1
)`

/**
 * Whether what was still waited for on a day had come in by then. Units that were let go of by that day
 * are not waited for; units let go of later were (PRC-REST-1).
 */
const completeBy = (day: typeof asked) => sql<boolean>`(
  coalesce((
    select sum(${purchaseReceiptLines.quantity}) from ${purchaseReceiptLines}
    inner join ${purchaseReceipts} on ${purchaseReceipts.tenantId} = ${purchaseReceiptLines.tenantId}
      and ${purchaseReceipts.id} = ${purchaseReceiptLines.receiptId}
    where ${purchaseReceiptLines.tenantId} = ${purchaseOrderLines.tenantId}
      and ${purchaseReceiptLines.purchaseOrderId} = ${purchaseOrderLines.purchaseOrderId}
      and ${purchaseReceiptLines.purchaseOrderLineId} = ${purchaseOrderLines.id}
      and coalesce(${purchaseReceipts.receivedOn},
        (${purchaseReceipts.receivedAt} at time zone 'utc')::date) <= ${day}
  ), 0) + coalesce((
    select ${purchaseOrderLineClosings.quantity} from ${purchaseOrderLineClosings}
    where ${purchaseOrderLineClosings.tenantId} = ${purchaseOrderLines.tenantId}
      and ${purchaseOrderLineClosings.purchaseOrderLineId} = ${purchaseOrderLines.id}
      and (${purchaseOrderLineClosings.createdAt} at time zone 'utc')::date <= ${day}
  ), 0) >= ${purchaseOrderLines.quantity}
)`

/** How well suppliers kept the days they promised (PRC-DATE-2). */
export const makeArrivalPunctuality = Effect.gen(function* () {
  const database = yield* Database
  const reaching = reachingCommand(yield* AuthorizationService)

  const arrivalPunctuality = Effect.fn("PurchaseDocumentService.arrivalPunctuality")(function* (
    input: Schema.Codec.Encoded<typeof ArrivalPunctualityInput>,
  ) {
    const { decoded, require } = yield* reaching(
      ArrivalPunctualityInput,
      ProcurementCapabilities.purchaseOrderRead,
    )(input)

    const { tenantId, legalEntityId, from, to } = decoded
    yield* require(legalEntityId)

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            supplierAccountId: purchaseOrders.supplierAccountId,
            cancelled: sql<boolean>`${purchaseOrders.status} = 'cancelled'`,
            onFirstDay: completeBy(expected("first")),
            onLastDay: completeBy(expected("last")),
            complete: completeBy(sql`'infinity'::date`),
            onAskedDay: sql<boolean | null>`case when ${asked} is not null
              then ${completeBy(asked)} end`,
          })
          .from(purchaseOrderLines)
          .innerJoin(
            purchaseOrders,
            and(
              eq(purchaseOrders.tenantId, purchaseOrderLines.tenantId),
              eq(purchaseOrders.id, purchaseOrderLines.purchaseOrderId),
            ),
          )
          .where(
            and(
              eq(purchaseOrders.tenantId, tenantId),
              eq(purchaseOrders.legalEntityId, legalEntityId),
              inArray(purchaseOrders.status, ["confirmed", "cancelled"]),
              isNotNull(purchaseOrders.confirmedAt),
              sql`${expected("first")} between ${from}::date and ${to}::date`,
              // A day that is not over can still be kept.
              sql`${expected("first")} < (now() at time zone 'utc')::date`,
            ),
          )
          .orderBy(asc(purchaseOrders.supplierAccountId)),
      "procurement.punctuality.read",
    )

    return {
      total: countPunctuality(rows),
      suppliers: [...Map.groupBy(rows, (row) => row.supplierAccountId)].map(
        ([supplierAccountId, lines]) => ({ supplierAccountId, ...countPunctuality(lines) }),
      ),
    } satisfies ArrivalPunctuality
  })

  return { arrivalPunctuality } satisfies Pick<PurchaseDateOperations, "arrivalPunctuality">
})
