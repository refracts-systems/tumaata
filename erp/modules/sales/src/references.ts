import { and, eq, inArray } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import {
  customerReturnReceipts,
  customerReturns,
  customers,
  deliveries,
  orders,
  quotations,
} from "../../../../db/schema/sales.ts"
import { Database } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  reachingCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { SalesCapabilities } from "./capabilities.ts"
import { anOrderOfDelivery } from "./delivery-orders.ts"
import { type DocumentFacts, FindReferencesInput } from "./documents-contract.ts"
import type { EntityFilter } from "./store.ts"

const dayOf = (instant: Date | null): string | null => instant?.toISOString().slice(0, 10) ?? null

/** The ids a caller asks for, and what limits them to the legal entities they may read (ADR-0187). */
type Asked = Pick<EntityFilter, "within"> & {
  readonly tenantId: string
  readonly ids: ReadonlyArray<string>
}

/** Reads what a list shows of quotations, orders, or deliveries it links to, by id. */
export const makeFindReferences = Effect.gen(function* () {
  const database = yield* Database
  const reaching = reachingCommand(yield* AuthorizationService)

  const quotationFacts = ({ tenantId, ids, within }: Asked) =>
    database.query(
      (db) =>
        db
          .select({
            id: quotations.id,
            number: quotations.number,
            state: quotations.status,
            legalEntityId: quotations.legalEntityId,
            partyId: customers.partyId,
            partyName: customers.name,
            amount: quotations.total,
            currency: quotations.currency,
            at: quotations.sentAt,
          })
          .from(quotations)
          .innerJoin(
            customers,
            and(
              eq(customers.tenantId, quotations.tenantId),
              eq(customers.id, quotations.customerId),
            ),
          )
          .where(
            and(
              eq(quotations.tenantId, tenantId),
              inArray(quotations.id, [...ids]),
              within(quotations.legalEntityId),
            ),
          ),
      "sales.quotation.references",
    )

  const orderFacts = ({ tenantId, ids, within }: Asked) =>
    database.query(
      (db) =>
        db
          .select({
            id: orders.id,
            number: orders.number,
            state: orders.status,
            legalEntityId: orders.legalEntityId,
            customerLegalEntityId: customers.legalEntityId,
            partyId: customers.partyId,
            partyName: customers.name,
            amount: orders.total,
            currency: orders.currency,
            at: orders.confirmedAt,
          })
          .from(orders)
          .innerJoin(
            customers,
            and(eq(customers.tenantId, orders.tenantId), eq(customers.id, orders.customerId)),
          )
          .where(
            and(
              eq(orders.tenantId, tenantId),
              inArray(orders.id, [...ids]),
              within(orders.legalEntityId),
            ),
          ),
      "sales.order.references",
    )

  const deliveryFacts = ({ tenantId, ids, within }: Asked) =>
    database.query(
      (db) =>
        db
          .select({
            id: deliveries.id,
            number: deliveries.number,
            legalEntityId: deliveries.legalEntityId,
            partyId: customers.partyId,
            partyName: customers.name,
            date: deliveries.deliveryDate,
          })
          .from(deliveries)
          .innerJoin(orders, and(eq(orders.tenantId, deliveries.tenantId), anOrderOfDelivery))
          .innerJoin(
            customers,
            and(eq(customers.tenantId, orders.tenantId), eq(customers.id, orders.customerId)),
          )
          .where(
            and(
              eq(deliveries.tenantId, tenantId),
              inArray(deliveries.id, [...ids]),
              within(deliveries.legalEntityId),
            ),
          ),
      "sales.delivery.references",
    )

  /** Goods that came back, under the number of the return that they belong to. */
  const returnReceiptFacts = ({ tenantId, ids, within }: Asked) =>
    database.query(
      (db) =>
        db
          .select({
            id: customerReturnReceipts.id,
            number: customerReturns.number,
            legalEntityId: customerReturns.legalEntityId,
            partyId: customers.partyId,
            partyName: customers.name,
            date: customerReturnReceipts.receivedOn,
          })
          .from(customerReturnReceipts)
          .innerJoin(
            customerReturns,
            and(
              eq(customerReturns.tenantId, customerReturnReceipts.tenantId),
              eq(customerReturns.id, customerReturnReceipts.returnId),
            ),
          )
          .innerJoin(
            orders,
            and(
              eq(orders.tenantId, customerReturns.tenantId),
              eq(orders.id, customerReturns.orderId),
            ),
          )
          .innerJoin(
            customers,
            and(eq(customers.tenantId, orders.tenantId), eq(customers.id, orders.customerId)),
          )
          .where(
            and(
              eq(customerReturnReceipts.tenantId, tenantId),
              inArray(customerReturnReceipts.id, [...ids]),
              within(customerReturns.legalEntityId),
            ),
          ),
      "sales.return_receipt.references",
    )

  return Effect.fn("SalesDocumentService.findReferences")(function* (
    input: Schema.Codec.Encoded<typeof FindReferencesInput>,
  ) {
    const { decoded, within } = yield* reaching(
      FindReferencesInput,
      input.type === "sales.quotation"
        ? SalesCapabilities.quotationRead
        : SalesCapabilities.orderRead,
    )(input)

    if (decoded.ids.length === 0) return []

    const asked = { ...decoded, within }

    switch (decoded.type) {
      case "sales.quotation":
        return (yield* quotationFacts(asked)).map(({ at, ...row }): DocumentFacts => ({
          ...row,
          date: dayOf(at),
        }))
      case "sales.order":
        return (yield* orderFacts(asked)).map(
          ({ at, customerLegalEntityId, ...row }): DocumentFacts => ({
            ...row,
            legalEntityId: row.legalEntityId ?? customerLegalEntityId,
            date: dayOf(at),
          }),
        )
      case "sales.delivery":
        return (yield* deliveryFacts(asked)).map((row): DocumentFacts => ({
          ...row,
          state: "delivered",
          amount: null,
          currency: null,
        }))
      case "sales.customer_return_receipt":
        return (yield* returnReceiptFacts(asked)).map((row): DocumentFacts => ({
          ...row,
          state: "received",
          amount: null,
          currency: null,
        }))
    }
  })
})
