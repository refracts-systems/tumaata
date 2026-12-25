import { and, asc, eq, lte, type SQL, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import {
  purchaseOrderLineDates,
  purchaseOrderLines,
  purchaseOrders,
  purchaseReceiptLines,
} from "../../../../db/schema/procurement.ts"
import { Database, latestDay, planDays } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  reachingCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { ProcurementCapabilities } from "./capabilities.ts"
import {
  PurchaseDateReasonRequired,
  PurchaseOrderInvalidState,
  PurchaseOrderLineNotFound,
  PurchaseOrderNotFound,
} from "./errors.ts"
import {
  type DueArrival,
  DueArrivalsInput,
  type PurchaseDateOperations,
  type PurchaseDates,
  PurchaseDatesInput,
  RecordPurchaseDateInput,
} from "./order-dates-contract.ts"
import { closedUnits } from "./order-rest.ts"
import { lineOrder } from "./store.ts"

type Line = PurchaseDates["lines"][number]

/** What was ordered, has not come in, and is still waited for; what went back to the supplier is not received again. */
const openUnits = sql<string>`(${purchaseOrderLines.quantity} - ${closedUnits} - coalesce((
  select sum(${purchaseReceiptLines.quantity}) from ${purchaseReceiptLines}
  where ${purchaseReceiptLines.tenantId} = ${purchaseOrderLines.tenantId}
    and ${purchaseReceiptLines.purchaseOrderId} = ${purchaseOrderLines.purchaseOrderId}
    and ${purchaseReceiptLines.purchaseOrderLineId} = ${purchaseOrderLines.id}
), 0))`

/** The day goods are expected: the last promise of the supplier, or else the last day we asked for. */
const isExpected = sql`(${purchaseOrderLineDates.kind}, ${purchaseOrderLineDates.version}) = (
  select newest.kind, newest.version from ${purchaseOrderLineDates} newest
  where newest.tenant_id = ${purchaseOrderLineDates.tenantId}
    and newest.purchase_order_line_id = ${purchaseOrderLineDates.purchaseOrderLineId}
  order by newest.kind = 'promised' desc, newest.version desc
  limit 1
)`

/** The days we asked for and the days suppliers promised, per order line (PRC-DATE-1). */
export const makePurchaseDates = Effect.gen(function* () {
  const database = yield* Database
  const reaching = reachingCommand(yield* AuthorizationService)

  const readDates = (tenantId: string, purchaseOrderId: string) =>
    database.transaction(async (tx) => {
      const lines = await tx
        .select({
          purchaseOrderLineId: purchaseOrderLines.id,
          productId: purchaseOrderLines.itemId,
          quantity: purchaseOrderLines.quantity,
        })
        .from(purchaseOrderLines)
        .where(
          and(
            eq(purchaseOrderLines.tenantId, tenantId),
            eq(purchaseOrderLines.purchaseOrderId, purchaseOrderId),
          ),
        )
        .orderBy(...lineOrder)

      const dates = await tx
        .select()
        .from(purchaseOrderLineDates)
        .where(
          and(
            eq(purchaseOrderLineDates.tenantId, tenantId),
            eq(purchaseOrderLineDates.purchaseOrderId, purchaseOrderId),
          ),
        )
        .orderBy(asc(purchaseOrderLineDates.createdAt), asc(purchaseOrderLineDates.version))

      const byLine = Map.groupBy(dates, (date) => date.purchaseOrderLineId)

      return lines.map((line): Line => {
        const history = (byLine.get(line.purchaseOrderLineId) ?? []).map((date) => ({
          kind: date.kind,
          dueOn: date.dueOn,
          reason: date.reason,
          recordedBy: date.recordedBy,
          recordedAt: date.createdAt.toISOString(),
        }))

        return {
          ...line,
          requestedOn: latestDay(history, "requested"),
          promisedOn: latestDay(history, "promised"),
          history,
        }
      })
    }, "procurement.purchase_order_date.read")

  /** The state of an order the caller reaches; `hold` makes two people who change its days wait. */
  const findOrder = Effect.fnUntraced(function* (
    tenantId: string,
    purchaseOrderId: string,
    { hold, reach }: { readonly hold: boolean; readonly reach?: SQL | undefined },
  ) {
    const [order] = yield* database.query((db) => {
      const found = db
        .select({ status: purchaseOrders.status, legalEntityId: purchaseOrders.legalEntityId })
        .from(purchaseOrders)
        .where(
          and(eq(purchaseOrders.tenantId, tenantId), eq(purchaseOrders.id, purchaseOrderId), reach),
        )

      return hold ? found.for("update") : found
    }, "procurement.purchase_order_date.order")

    return order ?? (yield* Effect.fail(new PurchaseOrderNotFound({ tenantId, purchaseOrderId })))
  })

  /** The lines the command is about; an id that is not on the order refuses it. */
  const linesOf = Effect.fnUntraced(function* (
    {
      tenantId,
      purchaseOrderId,
      purchaseOrderLineIds: named,
    }: Schema.Schema.Type<typeof RecordPurchaseDateInput>,
    lines: ReadonlyArray<Line>,
  ) {
    if (named === undefined) return lines
    const found = lines.filter((line) => named.includes(line.purchaseOrderLineId))
    const unknown = named.find((id) => !found.some((line) => line.purchaseOrderLineId === id))

    return unknown === undefined
      ? found
      : yield* Effect.fail(
          new PurchaseOrderLineNotFound({
            tenantId,
            purchaseOrderId,
            purchaseOrderLineId: unknown,
          }),
        )
  })

  const recordPurchaseDate = Effect.fn("PurchaseDocumentService.recordPurchaseDate")(function* (
    input: Schema.Codec.Encoded<typeof RecordPurchaseDateInput>,
  ) {
    const { decoded, require } = yield* reaching(
      RecordPurchaseDateInput,
      ProcurementCapabilities.purchaseOrderDateRecord,
    )(input)

    const { tenantId, purchaseOrderId, kind, dueOn, reason } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const { status, legalEntityId } = yield* findOrder(tenantId, purchaseOrderId, {
          hold: true,
        })

        yield* require(legalEntityId)

        if (status === "cancelled") {
          return yield* Effect.fail(
            new PurchaseOrderInvalidState({ tenantId, purchaseOrderId, status }),
          )
        }

        const named = yield* linesOf(decoded, yield* readDates(tenantId, purchaseOrderId))
        const { changed, unexplained } = planDays(named, decoded)

        if (unexplained !== undefined) {
          const { purchaseOrderLineId } = unexplained

          return yield* Effect.fail(
            new PurchaseDateReasonRequired({ tenantId, purchaseOrderId, purchaseOrderLineId }),
          )
        }

        if (changed.length > 0) {
          yield* database.query(
            (db) =>
              db.insert(purchaseOrderLineDates).values(
                changed.map(({ line, version }) => ({
                  tenantId,
                  purchaseOrderId,
                  purchaseOrderLineId: line.purchaseOrderLineId,
                  kind,
                  version,
                  dueOn,
                  reason: reason ?? null,
                  recordedBy: decoded.principal.userAccountId,
                })),
              ),
            "procurement.purchase_order_date.insert",
          )
        }

        return { purchaseOrderId, lines: yield* readDates(tenantId, purchaseOrderId) }
      }),
      "procurement.purchase_order_date.atomic",
    )
  })

  const getPurchaseDates = Effect.fn("PurchaseDocumentService.getPurchaseDates")(function* (
    input: Schema.Codec.Encoded<typeof PurchaseDatesInput>,
  ) {
    const { decoded, within } = yield* reaching(
      PurchaseDatesInput,
      ProcurementCapabilities.purchaseOrderRead,
    )(input)

    const { tenantId, purchaseOrderId } = decoded

    yield* findOrder(tenantId, purchaseOrderId, {
      hold: false,
      reach: within(purchaseOrders.legalEntityId),
    })

    return { purchaseOrderId, lines: yield* readDates(tenantId, purchaseOrderId) }
  })

  const listDueArrivals = Effect.fn("PurchaseDocumentService.listDueArrivals")(function* (
    input: Schema.Codec.Encoded<typeof DueArrivalsInput>,
  ) {
    const { decoded, require } = yield* reaching(
      DueArrivalsInput,
      ProcurementCapabilities.purchaseOrderRead,
    )(input)

    const { tenantId, legalEntityId, until } = decoded
    yield* require(legalEntityId)

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            purchaseOrderId: purchaseOrders.id,
            number: purchaseOrders.number,
            supplierAccountId: purchaseOrders.supplierAccountId,
            purchaseOrderLineId: purchaseOrderLines.id,
            productId: purchaseOrderLines.itemId,
            open: sql<string>`${openUnits}::text`,
            expectedOn: purchaseOrderLineDates.dueOn,
            kind: purchaseOrderLineDates.kind,
            recordedBy: purchaseOrderLineDates.recordedBy,
          })
          .from(purchaseOrderLineDates)
          .innerJoin(
            purchaseOrderLines,
            and(
              eq(purchaseOrderLines.tenantId, purchaseOrderLineDates.tenantId),
              eq(purchaseOrderLines.id, purchaseOrderLineDates.purchaseOrderLineId),
            ),
          )
          .innerJoin(
            purchaseOrders,
            and(
              eq(purchaseOrders.tenantId, purchaseOrderLines.tenantId),
              eq(purchaseOrders.id, purchaseOrderLines.purchaseOrderId),
            ),
          )
          .where(
            and(
              eq(purchaseOrderLineDates.tenantId, tenantId),
              lte(purchaseOrderLineDates.dueOn, until),
              isExpected,
              eq(purchaseOrders.legalEntityId, legalEntityId),
              eq(purchaseOrders.status, "confirmed"),
              sql`${openUnits} > 0`,
            ),
          )
          // Not cut: a detector resolves what is not in the list (ADR-0211).
          .orderBy(asc(purchaseOrderLineDates.dueOn), asc(purchaseOrders.number), ...lineOrder),
      "procurement.purchase_order_date.due",
    )

    return [...Map.groupBy(rows, (row) => row.purchaseOrderId).values()].map(
      (lines): DueArrival => {
        const { purchaseOrderId, number, supplierAccountId, expectedOn, recordedBy } = lines[0]!

        return {
          purchaseOrderId,
          number,
          supplierAccountId,
          expectedOn,
          recordedBy,
          lines: lines.map((line) => ({
            purchaseOrderLineId: line.purchaseOrderLineId,
            productId: line.productId,
            open: line.open,
            expectedOn: line.expectedOn,
            kind: line.kind,
          })),
        }
      },
    )
  })

  return { recordPurchaseDate, getPurchaseDates, listDueArrivals } satisfies Omit<
    PurchaseDateOperations,
    "arrivalPunctuality"
  >
})
