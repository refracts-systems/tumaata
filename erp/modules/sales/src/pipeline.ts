import { and, asc, count, eq, inArray, isNull, min, not, notExists, or, sum } from "drizzle-orm"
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
  reachingCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { SalesCapabilities } from "./capabilities.ts"
import { orderWasDelivered } from "./delivery-orders.ts"
import { readObligations } from "./obligations.ts"
import {
  PipelineFactsInput,
  type SalesPipelineFacts,
  SalesStageInput,
  type StagedDocument,
} from "./documents-contract.ts"

type EntityRequest = Schema.Schema.Type<typeof PipelineFactsInput>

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

/**
 * An order belongs to the legal entity stored on it. One confirmed before it was stored counts in its
 * customer's, but only for a caller who may read the whole tenant (ADR-0187 decision 7).
 */
export const orderIn = (legalEntityId: string, wholeTenant: boolean) =>
  wholeTenant
    ? or(
        eq(orders.legalEntityId, legalEntityId),
        and(isNull(orders.legalEntityId), eq(customers.legalEntityId, legalEntityId)),
      )
    : eq(orders.legalEntityId, legalEntityId)

type EntityScope = {
  readonly tenantId: string
  readonly legalEntityId: string
  readonly wholeTenant: boolean
}

const confirmedIn = ({ tenantId, legalEntityId, wholeTenant }: EntityScope) =>
  and(
    eq(orders.tenantId, tenantId),
    eq(orders.status, "confirmed"),
    orderIn(legalEntityId, wholeTenant),
  )

/** Confirmed orders with nothing delivered. */
const atOrder = (tx: DrizzleTransaction, scope: EntityScope) =>
  and(confirmedIn(scope), not(orderWasDelivered(tx)))

/** The stages of the flow board that Sales knows (E3): their totals, and the documents at one. */
export const makePipeline = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService

  /** Decodes a read of one legal entity in which the caller may read both orders and quotations. */
  const readsEntity = <T extends EntityRequest>(schema: Schema.Decoder<T>) =>
    Effect.fnUntraced(function* (input: Schema.Codec.Encoded<typeof schema>) {
      const { decoded, wholeTenant, require } = yield* reachingCommand(authorization)(
        schema,
        SalesCapabilities.orderRead,
      )(input)

      const { principal, tenantId, legalEntityId } = decoded
      yield* require(legalEntityId)
      yield* authorization.authorize({
        principal,
        tenantId,
        legalEntityId,
        capability: SalesCapabilities.quotationRead,
      })

      return { decoded, scope: { tenantId, legalEntityId, wholeTenant } }
    })

  const getPipelineFacts = Effect.fn("SalesDocumentService.getPipelineFacts")(function* (
    input: Schema.Codec.Encoded<typeof PipelineFactsInput>,
  ) {
    const { scope } = yield* readsEntity(PipelineFactsInput)(input)
    const { tenantId, legalEntityId } = scope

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
        .where(atOrder(tx, scope))
        .groupBy(orders.currency)

      const inEntity = confirmedIn(scope)

      const begun = await tx
        .select({
          orderId: deliveryLines.orderId,
          currency: orders.currency,
          first: min(deliveries.deliveryDate),
        })
        .from(deliveryLines)
        .innerJoin(
          deliveries,
          and(
            eq(deliveries.tenantId, deliveryLines.tenantId),
            eq(deliveries.id, deliveryLines.deliveryId),
          ),
        )
        .innerJoin(
          orders,
          and(eq(orders.tenantId, deliveryLines.tenantId), eq(orders.id, deliveryLines.orderId)),
        )
        .innerJoin(
          customers,
          and(eq(customers.tenantId, orders.tenantId), eq(customers.id, orders.customerId)),
        )
        .where(and(inEntity, eq(deliveryLines.tenantId, tenantId)))
        .groupBy(deliveryLines.orderId, orders.currency)

      const deliveredLines =
        begun.length === 0
          ? []
          : await tx
              .select({
                orderId: deliveryLines.orderId,
                orderLineId: deliveryLines.orderLineId,
                unitPrice: orderLines.unitPrice,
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
                    begun.map((row) => row.orderId),
                  ),
                ),
              )
              .groupBy(deliveryLines.orderId, deliveryLines.orderLineId, orderLines.unitPrice)

      const obligations = await readObligations(
        tx,
        tenantId,
        begun.map((row) => row.orderId),
      )

      const linesByOrder = Map.groupBy(deliveredLines, (line) => line.orderId)

      return {
        quotations: stageOf(quotationRows),
        orders: stageOf(orderRows),
        delivered: begun.map((row) => ({
          orderId: row.orderId,
          firstDeliveryDate: row.first!,
          currency: row.currency,
          lines: (linesByOrder.get(row.orderId) ?? []).map((line) => ({
            orderLineId: line.orderLineId,
            // What may be invoiced of it: returned and unproven units wait for something else.
            delivered: (obligations.get(line.orderLineId)?.chargeable ?? 0n).toString(),
            unitPrice: line.unitPrice,
          })),
        })),
      } satisfies SalesPipelineFacts
    }, "sales.pipeline.facts")
  })

  const listStage = Effect.fn("SalesDocumentService.listStage")(function* (
    input: Schema.Codec.Encoded<typeof SalesStageInput>,
  ) {
    const { decoded, scope } = yield* readsEntity(SalesStageInput)(input)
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
              .where(atOrder(tx, scope))
              .orderBy(asc(orders.confirmedAt), asc(orders.id))
              .limit(limit),
      "sales.pipeline.stage",
    )

    return rows.map(({ at, ...row }): StagedDocument => ({ ...row, date: asDate(at) }))
  })

  return { getPipelineFacts, listStage }
})
