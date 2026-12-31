import { and, eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import { customers, deliveries, deliveryProofs, orders } from "../../../../db/schema/sales.ts"
import { Database } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  legalEntityCommand,
  reachingCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { SalesCapabilities } from "./capabilities.ts"
import { deliveredOrders } from "./delivery-orders.ts"
import { CustomerNotFound } from "./errors.ts"
import {
  type DeliveredWork,
  DeliveredWorkInput,
  type InvoicingOperations,
  SetInvoicingTermsInput,
} from "./invoicing-contract.ts"
import { obligationOf, readDeliveredLines } from "./obligations.ts"

/** When and on what a customer is invoiced, and what was delivered for it (ADR-0200). */
export const makeInvoicingOperations = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const reaching = reachingCommand(authorization)
  const ofEntity = legalEntityCommand(authorization)

  const setInvoicingTerms = Effect.fn("SalesDocumentService.setInvoicingTerms")(function* (
    input: Schema.Codec.Encoded<typeof SetInvoicingTermsInput>,
  ) {
    const { decoded, require } = yield* reaching(
      SetInvoicingTermsInput,
      SalesCapabilities.invoicingTermConfigure,
    )(input)

    const { tenantId, customerId, basis, cadence } = decoded
    const here = and(eq(customers.tenantId, tenantId), eq(customers.id, customerId))

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const [customer] = yield* database.query(
          (db) =>
            db
              .select({ legalEntityId: customers.legalEntityId })
              .from(customers)
              .where(here)
              .for("update"),
          "sales.customer.invoicing_terms.lock",
        )

        if (customer === undefined) {
          return yield* Effect.fail(new CustomerNotFound({ tenantId, customerId }))
        }

        yield* require(customer.legalEntityId)

        yield* database.query(
          (db) =>
            db
              .update(customers)
              .set({ invoiceBasis: basis, invoiceCadence: cadence, updatedAt: new Date() })
              .where(here),
          "sales.customer.invoicing_terms.set",
        )

        return { basis, cadence }
      }),
      "sales.customer.invoicing_terms",
    )
  })

  const listDeliveredWork = Effect.fn("SalesDocumentService.listDeliveredWork")(function* (
    input: Schema.Codec.Encoded<typeof DeliveredWorkInput>,
  ) {
    const { tenantId, legalEntityId, customerId } = yield* ofEntity(
      DeliveredWorkInput,
      SalesCapabilities.orderRead,
    )(input)

    return yield* database.transaction(async (tx) => {
      const ofDelivery = deliveredOrders(tx)

      const delivered = await tx
        .select({
          deliveryId: deliveries.id,
          deliveryNumber: deliveries.number,
          deliveryDate: deliveries.deliveryDate,
          provenOn: deliveryProofs.receivedOn,
          orderId: orders.id,
          orderNumber: orders.number,
          customerId: orders.customerId,
          basis: orders.invoiceBasis,
        })
        .from(deliveries)
        .innerJoin(
          ofDelivery,
          and(
            eq(ofDelivery.tenantId, deliveries.tenantId),
            eq(ofDelivery.deliveryId, deliveries.id),
          ),
        )
        .innerJoin(
          orders,
          and(eq(orders.tenantId, ofDelivery.tenantId), eq(orders.id, ofDelivery.orderId)),
        )
        .innerJoin(
          customers,
          and(eq(customers.tenantId, orders.tenantId), eq(customers.id, orders.customerId)),
        )
        .leftJoin(
          deliveryProofs,
          and(
            eq(deliveryProofs.tenantId, deliveries.tenantId),
            eq(deliveryProofs.deliveryId, deliveries.id),
          ),
        )
        .where(
          and(
            eq(deliveries.tenantId, tenantId),
            eq(deliveries.legalEntityId, legalEntityId),
            eq(orders.status, "confirmed"),
            customerId === undefined
              ? eq(customers.invoiceCadence, "month")
              : eq(customers.id, customerId),
          ),
        )

      const byDelivery = new Map(delivered.map((row) => [`${row.deliveryId}:${row.orderId}`, row]))
      const orderIds = [...new Set(delivered.map((row) => row.orderId))]
      const lines = await readDeliveredLines(tx, tenantId, orderIds)

      return lines.flatMap((line): ReadonlyArray<DeliveredWork> => {
        const delivery = byDelivery.get(`${line.deliveryId}:${line.orderId}`)

        if (delivery === undefined) return []

        return [
          {
            customerId: delivery.customerId,
            orderId: line.orderId,
            orderNumber: delivery.orderNumber,
            orderLineId: line.orderLineId,
            deliveryId: line.deliveryId,
            deliveryNumber: delivery.deliveryNumber,
            chargeableFrom: delivery.basis === "proof" ? delivery.provenOn : delivery.deliveryDate,
            delivered: line.delivered.toString(),
            chargeable: obligationOf(delivery.basis, [line]).chargeable.toString(),
          },
        ]
      })
    }, "sales.delivered_work.list")
  })

  return { setInvoicingTerms, listDeliveredWork } satisfies InvoicingOperations
})
