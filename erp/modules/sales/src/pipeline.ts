import { and, asc, count, eq, inArray, isNull, min, notExists, or, sum } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import {
  customers,
  deliveries,
  deliveryLines,
  orderLines,
  orders,
  quotations,
} from "../../../../db/schema/sales.ts"
import { Database, type DrizzleTransaction } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { SalesCapabilities } from "./capabilities.ts"
import {
  PipelineFactsInput,
  type SalesPipelineFacts,
  SalesStageInput,
  type StagedDocument,
} from "./documents-contract.ts"

type Principal = Schema.Schema.Type<typeof PipelineFactsInput>["principal"]

const asDate = (value: Date | string | null): string | null =>
  value === null ? null : new Date(value).toISOString().slice(0, 10)

/** One row per currency becomes one stage. */
const stageOf = (
  rows: ReadonlyArray<{
    readonly currency: string | null
    readonly count: number
    readonly oldest: Date | string | null
    readonly amount: string | null
  }>,
): SalesPipelineFacts["orders"] => ({
  count: rows.reduce((total, row) => total + row.count, 0),
  oldestDate: rows.flatMap((row) => asDate(row.oldest) ?? []).toSorted()[0] ?? null,
  values: rows.map((row) => ({ currency: row.currency, amount: row.amount ?? "0" })),
})

/** Quotations sent or accepted, with no order made from them. */
const atQuotation = (tx: DrizzleTransaction, tenantId: string, legalEntityId: string) =>
  and(
    eq(quotations.tenantId, tenantId),
    eq(quotations.legalEntityId, legalEntityId),
    inArray(quotations.status, ["sent", "accepted"]),
    notExists(
      tx
        .select({ id: orders.id })
        .from(orders)
        .where(
          and(
            eq(orders.tenantId, quotations.tenantId),
            eq(orders.quotationId, quotations.id),
            inArray(orders.status, ["draft", "confirmed"]),
          ),
        ),
    ),
  )

const customerOfOrder = and(
  eq(customers.tenantId, orders.tenantId),
  eq(customers.id, orders.customerId),
)

/** An order belongs to its own legal entity, else to its customer's (as deliveries do). */
const confirmedIn = (tenantId: string, legalEntityId: string) =>
  and(
    eq(orders.tenantId, tenantId),
    eq(orders.status, "confirmed"),
    or(
      eq(orders.legalEntityId, legalEntityId),
      and(isNull(orders.legalEntityId), eq(customers.legalEntityId, legalEntityId)),
    ),
  )

/** Confirmed orders with nothing delivered. */
const atOrder = (tx: DrizzleTransaction, tenantId: string, legalEntityId: string) =>
  and(
    confirmedIn(tenantId, legalEntityId),
    notExists(
      tx
        .select({ id: deliveries.id })
        .from(deliveries)
        .where(and(eq(deliveries.tenantId, orders.tenantId), eq(deliveries.orderId, orders.id))),
    ),
  )

/** The stages of the flow board that Sales knows (E3): their totals, and the documents at one. */
export const makePipeline = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const authorized = scopedCommand(authorization)

  const mayReadQuotations = (scope: { readonly principal: Principal; readonly tenantId: string }) =>
    authorization.authorize({
      principal: scope.principal,
      tenantId: scope.tenantId,
      capability: SalesCapabilities.quotationRead,
    })

  const getPipelineFacts = Effect.fn("SalesDocumentService.getPipelineFacts")(function* (
    input: Schema.Codec.Encoded<typeof PipelineFactsInput>,
  ) {
    const decoded = yield* authorized(PipelineFactsInput, SalesCapabilities.orderRead)(input)
    yield* mayReadQuotations(decoded)
    const { tenantId, legalEntityId } = decoded

    return yield* database.transaction(async (tx) => {
      const quotationRows = await tx
        .select({
          currency: quotations.currency,
          count: count(),
          oldest: min(quotations.sentAt),
          amount: sum(quotations.total),
        })
        .from(quotations)
        .where(atQuotation(tx, tenantId, legalEntityId))
        .groupBy(quotations.currency)

      const orderRows = await tx
        .select({
          currency: orders.currency,
          count: count(),
          oldest: min(orders.confirmedAt),
          amount: sum(orders.total),
        })
        .from(orders)
        .innerJoin(customers, customerOfOrder)
        .where(atOrder(tx, tenantId, legalEntityId))
        .groupBy(orders.currency)

      const inEntity = confirmedIn(tenantId, legalEntityId)

      const deliveredOrders = await tx
        .select({
          orderId: deliveries.orderId,
          currency: orders.currency,
          first: min(deliveries.deliveryDate),
        })
        .from(deliveries)
        .innerJoin(
          orders,
          and(eq(orders.tenantId, deliveries.tenantId), eq(orders.id, deliveries.orderId)),
        )
        .innerJoin(
          customers,
          and(eq(customers.tenantId, orders.tenantId), eq(customers.id, orders.customerId)),
        )
        .where(and(inEntity, eq(deliveries.tenantId, tenantId)))
        .groupBy(deliveries.orderId, orders.currency)

      const deliveredLines =
        deliveredOrders.length === 0
          ? []
          : await tx
              .select({
                orderId: deliveryLines.orderId,
                orderLineId: deliveryLines.orderLineId,
                unitPrice: orderLines.unitPrice,
                delivered: sum(deliveryLines.quantity),
              })
              .from(deliveryLines)
              .innerJoin(
                orderLines,
                and(
                  eq(orderLines.tenantId, deliveryLines.tenantId),
                  eq(orderLines.id, deliveryLines.orderLineId),
                ),
              )
              .where(
                and(
                  eq(deliveryLines.tenantId, tenantId),
                  inArray(
                    deliveryLines.orderId,
                    deliveredOrders.map((row) => row.orderId),
                  ),
                ),
              )
              .groupBy(deliveryLines.orderId, deliveryLines.orderLineId, orderLines.unitPrice)

      const linesByOrder = Map.groupBy(deliveredLines, (line) => line.orderId)

      return {
        quotations: stageOf(quotationRows),
        orders: stageOf(orderRows),
        delivered: deliveredOrders.map((row) => ({
          orderId: row.orderId,
          firstDeliveryDate: row.first!,
          currency: row.currency,
          lines: (linesByOrder.get(row.orderId) ?? []).map((line) => ({
            orderLineId: line.orderLineId,
            delivered: line.delivered ?? "0",
            unitPrice: line.unitPrice,
          })),
        })),
      } satisfies SalesPipelineFacts
    }, "sales.pipeline.facts")
  })

  const listStage = Effect.fn("SalesDocumentService.listStage")(function* (
    input: Schema.Codec.Encoded<typeof SalesStageInput>,
  ) {
    const decoded = yield* authorized(SalesStageInput, SalesCapabilities.orderRead)(input)
    yield* mayReadQuotations(decoded)
    const { tenantId, legalEntityId, stage, limit } = decoded

    const rows = yield* database.transaction(
      (tx) =>
        stage === "quotation"
          ? tx
              .select({
                id: quotations.id,
                at: quotations.sentAt,
                value: quotations.total,
                currency: quotations.currency,
              })
              .from(quotations)
              .where(atQuotation(tx, tenantId, legalEntityId))
              .orderBy(asc(quotations.sentAt), asc(quotations.id))
              .limit(limit)
          : tx
              .select({
                id: orders.id,
                at: orders.confirmedAt,
                value: orders.total,
                currency: orders.currency,
              })
              .from(orders)
              .innerJoin(customers, customerOfOrder)
              .where(atOrder(tx, tenantId, legalEntityId))
              .orderBy(asc(orders.confirmedAt), asc(orders.id))
              .limit(limit),
      "sales.pipeline.stage",
    )

    return rows.map(({ at, ...row }): StagedDocument => ({ ...row, date: asDate(at) }))
  })

  return { getPipelineFacts, listStage }
})
