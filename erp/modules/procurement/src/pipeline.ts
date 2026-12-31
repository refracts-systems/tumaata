import { and, asc, count, eq, inArray, min, notExists, sum } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import {
  purchaseOrderLines,
  purchaseOrders,
  purchaseReceiptLines,
  purchaseReceipts,
  purchaseReturnLines,
} from "../../../../db/schema/procurement.ts"
import { Database, type DrizzleTransaction } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  legalEntityCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { ProcurementCapabilities } from "./capabilities.ts"
import {
  PipelineFactsInput,
  type PurchasePipelineFacts,
  PurchaseStageInput,
  type StagedDocument,
} from "./documents-contract.ts"
import { linesForOrder } from "./receipt-orders.ts"

const asDate = (value: Date | string | null): string | null =>
  value === null ? null : new Date(value).toISOString().slice(0, 10)

const confirmedIn = (tenantId: string, legalEntityId: string) =>
  and(
    eq(purchaseOrders.tenantId, tenantId),
    eq(purchaseOrders.legalEntityId, legalEntityId),
    eq(purchaseOrders.status, "confirmed"),
  )

/** Confirmed orders with nothing received. */
const atOrdered = (tx: DrizzleTransaction, tenantId: string, legalEntityId: string) =>
  and(confirmedIn(tenantId, legalEntityId), notExists(linesForOrder(tx)))

/** The stages of the flow board that Procurement knows (E3): totals, and the orders at one. */
export const makePipeline = Effect.gen(function* () {
  const database = yield* Database
  const readsEntity = legalEntityCommand(yield* AuthorizationService)

  const getPipelineFacts = Effect.fn("PurchaseDocumentService.getPipelineFacts")(function* (
    input: Schema.Codec.Encoded<typeof PipelineFactsInput>,
  ) {
    const decoded = yield* readsEntity(
      PipelineFactsInput,
      ProcurementCapabilities.purchaseOrderRead,
    )(input)

    const { tenantId, legalEntityId } = decoded

    return yield* database.transaction(async (tx) => {
      const [orderedRow] = await tx
        .select({
          count: count(),
          oldest: min(purchaseOrders.confirmedAt),
          amount: sum(purchaseOrders.total),
        })
        .from(purchaseOrders)
        .where(atOrdered(tx, tenantId, legalEntityId))

      const inEntity = confirmedIn(tenantId, legalEntityId)

      const receivedOrders = await tx
        .select({
          purchaseOrderId: purchaseReceiptLines.purchaseOrderId,
          first: min(purchaseReceipts.receivedAt),
        })
        .from(purchaseReceiptLines)
        .innerJoin(
          purchaseReceipts,
          and(
            eq(purchaseReceipts.tenantId, purchaseReceiptLines.tenantId),
            eq(purchaseReceipts.id, purchaseReceiptLines.receiptId),
          ),
        )
        .innerJoin(
          purchaseOrders,
          and(
            eq(purchaseOrders.tenantId, purchaseReceiptLines.tenantId),
            eq(purchaseOrders.id, purchaseReceiptLines.purchaseOrderId),
          ),
        )
        .where(and(inEntity, eq(purchaseReceiptLines.tenantId, tenantId)))
        .groupBy(purchaseReceiptLines.purchaseOrderId)

      const orderIds = receivedOrders.map((row) => row.purchaseOrderId)

      const received =
        orderIds.length === 0
          ? []
          : await tx
              .select({
                purchaseOrderId: purchaseReceiptLines.purchaseOrderId,
                lineId: purchaseReceiptLines.purchaseOrderLineId,
                unitPrice: purchaseOrderLines.unitPrice,
                quantity: sum(purchaseReceiptLines.quantity),
              })
              .from(purchaseReceiptLines)
              .innerJoin(
                purchaseOrderLines,
                and(
                  eq(purchaseOrderLines.tenantId, purchaseReceiptLines.tenantId),
                  eq(purchaseOrderLines.id, purchaseReceiptLines.purchaseOrderLineId),
                ),
              )
              .where(
                and(
                  eq(purchaseReceiptLines.tenantId, tenantId),
                  inArray(purchaseReceiptLines.purchaseOrderId, orderIds),
                ),
              )
              .groupBy(
                purchaseReceiptLines.purchaseOrderId,
                purchaseReceiptLines.purchaseOrderLineId,
                purchaseOrderLines.unitPrice,
              )

      const returned =
        orderIds.length === 0
          ? []
          : await tx
              .select({
                lineId: purchaseReturnLines.purchaseOrderLineId,
                quantity: sum(purchaseReturnLines.quantity),
              })
              .from(purchaseReturnLines)
              .where(
                and(
                  eq(purchaseReturnLines.tenantId, tenantId),
                  inArray(purchaseReturnLines.purchaseOrderId, orderIds),
                ),
              )
              .groupBy(purchaseReturnLines.purchaseOrderLineId)

      const returnedBy = new Map(returned.map((row) => [row.lineId, BigInt(row.quantity ?? "0")]))
      const linesByOrder = Map.groupBy(received, (line) => line.purchaseOrderId)

      return {
        ordered: {
          count: orderedRow!.count,
          oldestDate: asDate(orderedRow!.oldest),
          values:
            orderedRow!.amount === null ? [] : [{ currency: null, amount: orderedRow!.amount }],
        },
        received: receivedOrders.map((row) => ({
          purchaseOrderId: row.purchaseOrderId,
          firstReceiptDate: asDate(row.first)!,
          lines: (linesByOrder.get(row.purchaseOrderId) ?? []).map((line) => ({
            purchaseOrderLineId: line.lineId,
            unitPrice: line.unitPrice,
            receivedNetOfReturns: (
              BigInt(line.quantity ?? "0") - (returnedBy.get(line.lineId) ?? 0n)
            ).toString(),
          })),
        })),
      } satisfies PurchasePipelineFacts
    }, "procurement.pipeline.facts")
  })

  const listOrdered = Effect.fn("PurchaseDocumentService.listOrdered")(function* (
    input: Schema.Codec.Encoded<typeof PurchaseStageInput>,
  ) {
    const decoded = yield* readsEntity(
      PurchaseStageInput,
      ProcurementCapabilities.purchaseOrderRead,
    )(input)

    const rows = yield* database.transaction(
      (tx) =>
        tx
          .select({
            id: purchaseOrders.id,
            at: purchaseOrders.confirmedAt,
            value: purchaseOrders.total,
          })
          .from(purchaseOrders)
          .where(atOrdered(tx, decoded.tenantId, decoded.legalEntityId))
          .orderBy(asc(purchaseOrders.confirmedAt), asc(purchaseOrders.id))
          .limit(decoded.limit),
      "procurement.pipeline.stage",
    )

    return rows.map(({ at, ...row }): StagedDocument => ({
      ...row,
      date: asDate(at),
      currency: null,
    }))
  })

  return { getPipelineFacts, listOrdered }
})
