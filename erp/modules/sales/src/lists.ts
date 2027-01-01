import { and, eq, type SQL, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { numberText } from "../../../../db/schema/common.ts"
import {
  customerGroups,
  customerReturnLines,
  customerReturns,
  customers,
  customerSearchText,
  deliveries,
  deliveryLines,
  orderLines,
  orders,
  quotationLines,
  quotations,
} from "../../../../db/schema/sales.ts"
import { CustomFieldService } from "../../../../framework/modules/custom-fields/mod.ts"
import { documentList } from "../../../../framework/modules/list-filters/mod.ts"
import { balanceField, PartyBalances, withBalances } from "../../party/mod.ts"
import { SalesCapabilities } from "./capabilities.ts"
import { SalesLists } from "./lists-contract.ts"

const customer = { kind: "reference", target: "sales.customer" } as const
const product = { productTarget: "product.product" } as const

/** Amounts are compared in one currency: that of the legal entity, which most documents do not name. */
const ownCurrency = (table: typeof orders | typeof quotations) => (currency: string) =>
  sql`coalesce(${table.currency}, ${currency}) = ${currency}`

const ordersList = documentList({
  name: "sales.order_list",
  read: SalesCapabilities.orderRead,
  documents: {
    table: orders,
    id: orders.id,
    tenantId: orders.tenantId,
    legalEntityId: orders.legalEntityId,
  },
  order: { newest: orders.createdAt, instant: true },
  search: numberText(orders),
  fields: {
    customer: { ...customer, column: orders.customerId },
    status: {
      kind: "choice",
      options: {
        draft: sql`${orders.status} = 'draft'`,
        confirmed: sql`${orders.status} = 'confirmed'`,
        cancelled: sql`${orders.status} = 'cancelled'`,
      },
    },
    created: { kind: "date", column: orders.createdAt, instant: true },
    confirmed: { kind: "date", nullable: true, column: orders.confirmedAt, instant: true },
    total: { kind: "money", column: orders.total },
  },
  inCurrency: ownCurrency(orders),
  ranked: { customer: orders.customerId },
  lines: {
    ...product,
    table: orderLines,
    tenantId: orderLines.tenantId,
    documentId: orderLines.orderId,
    id: orderLines.id,
    product: orderLines.itemId,
    quantity: orderLines.quantity,
    description: orderLines.description,
    unitPrice: orderLines.unitPrice,
  },
  page: async (db, { where, orderBy, limit, position }) => {
    const rows = await db
      .select({
        document: {
          id: orders.id,
          number: orders.number,
          customerId: orders.customerId,
          customerName: customers.name,
          status: orders.status,
          total: orders.total,
          currency: orders.currency,
          createdAt: orders.createdAt,
          confirmedAt: orders.confirmedAt,
        },
        position,
      })
      .from(orders)
      .innerJoin(
        customers,
        and(eq(customers.tenantId, orders.tenantId), eq(customers.id, orders.customerId)),
      )
      .where(where)
      .orderBy(...orderBy)
      .limit(limit)

    return rows.map(({ document, position: at }) => ({
      position: at,
      document: {
        ...document,
        createdAt: document.createdAt.toISOString(),
        confirmedAt: document.confirmedAt?.toISOString() ?? null,
      },
    }))
  },
})

const quotationsList = documentList({
  name: "sales.quotation_list",
  read: SalesCapabilities.quotationRead,
  documents: {
    table: quotations,
    id: quotations.id,
    tenantId: quotations.tenantId,
    legalEntityId: quotations.legalEntityId,
  },
  order: { newest: quotations.createdAt, instant: true },
  search: numberText(quotations),
  fields: {
    customer: { ...customer, column: quotations.customerId },
    status: {
      kind: "choice",
      options: {
        draft: sql`${quotations.status} = 'draft'`,
        sent: sql`${quotations.status} = 'sent'`,
        accepted: sql`${quotations.status} = 'accepted'`,
        rejected: sql`${quotations.status} = 'rejected'`,
        expired: sql`${quotations.status} = 'expired'`,
      },
    },
    created: { kind: "date", column: quotations.createdAt, instant: true },
    valid_until: { kind: "date", nullable: true, column: quotations.validUntil },
    total: { kind: "money", column: quotations.total },
  },
  inCurrency: ownCurrency(quotations),
  ranked: { customer: quotations.customerId },
  lines: {
    ...product,
    table: quotationLines,
    tenantId: quotationLines.tenantId,
    documentId: quotationLines.quotationId,
    id: quotationLines.id,
    product: quotationLines.productId,
    quantity: quotationLines.quantity,
    description: quotationLines.description,
    unitPrice: quotationLines.unitPrice,
  },
  page: async (db, { where, orderBy, limit, position }) => {
    const rows = await db
      .select({
        document: {
          id: quotations.id,
          number: quotations.number,
          customerId: quotations.customerId,
          customerName: customers.name,
          status: quotations.status,
          total: quotations.total,
          currency: quotations.currency,
          validUntil: quotations.validUntil,
          createdAt: quotations.createdAt,
        },
        position,
      })
      .from(quotations)
      .innerJoin(
        customers,
        and(eq(customers.tenantId, quotations.tenantId), eq(customers.id, quotations.customerId)),
      )
      .where(where)
      .orderBy(...orderBy)
      .limit(limit)

    return rows.map(({ document, position: at }) => ({
      position: at,
      document: { ...document, createdAt: document.createdAt.toISOString() },
    }))
  },
})

/** The orders of a delivery are those of its lines, and all of them are of one customer (SAL-DLV-3). */
const forCustomer = (reference: SQL) =>
  sql`exists (
    select from ${deliveryLines}
    inner join ${orders} on ${orders.tenantId} = ${deliveryLines.tenantId}
      and ${orders.id} = ${deliveryLines.orderId}
    where ${deliveryLines.tenantId} = ${deliveries.tenantId}
      and ${deliveryLines.deliveryId} = ${deliveries.id}
      and ${reference}
  )`

const deliveriesList = documentList({
  name: "sales.delivery_list",
  read: SalesCapabilities.orderRead,
  documents: {
    table: deliveries,
    id: deliveries.id,
    tenantId: deliveries.tenantId,
    legalEntityId: deliveries.legalEntityId,
  },
  order: { newest: deliveries.deliveryDate },
  search: numberText(deliveries),
  fields: {
    customer: { ...customer, column: orders.customerId, beside: forCustomer },
    warehouse: {
      kind: "reference",
      target: "inventory.warehouse",
      column: deliveries.warehouseId,
    },
    delivery_date: { kind: "date", column: deliveries.deliveryDate },
  },
  ranked: { warehouse: deliveries.warehouseId },
  lines: {
    ...product,
    table: deliveryLines,
    beside: {
      table: orderLines,
      on: sql`${orderLines.tenantId} = ${deliveryLines.tenantId} and ${orderLines.id} = ${deliveryLines.orderLineId}`,
    },
    tenantId: deliveryLines.tenantId,
    documentId: deliveryLines.deliveryId,
    id: deliveryLines.id,
    product: orderLines.itemId,
    quantity: deliveryLines.quantity,
    description: orderLines.description,
  },
  page: (db, { where, orderBy, limit, position }) =>
    db
      .select({
        document: {
          id: deliveries.id,
          number: deliveries.number,
          customerId: customers.id,
          customerName: customers.name,
          orderId: deliveries.orderId,
          warehouseId: deliveries.warehouseId,
          deliveryDate: deliveries.deliveryDate,
        },
        position,
      })
      .from(deliveries)
      .innerJoin(
        customers,
        and(
          eq(customers.tenantId, deliveries.tenantId),
          eq(
            customers.id,
            sql`(
              select ${orders.customerId} from ${deliveryLines}
              inner join ${orders} on ${orders.tenantId} = ${deliveryLines.tenantId}
                and ${orders.id} = ${deliveryLines.orderId}
              where ${deliveryLines.tenantId} = ${deliveries.tenantId}
                and ${deliveryLines.deliveryId} = ${deliveries.id}
              limit 1
            )`,
          ),
        ),
      )
      .where(where)
      .orderBy(...orderBy)
      .limit(limit),
})

/** The customer of a return is that of its order. */
const ofOrder = (reference: SQL) =>
  sql`exists (
    select from ${orders}
    where ${orders.tenantId} = ${customerReturns.tenantId}
      and ${orders.id} = ${customerReturns.orderId}
      and ${reference}
  )`

const returnsList = documentList({
  name: "sales.return_list",
  read: SalesCapabilities.orderRead,
  documents: {
    table: customerReturns,
    id: customerReturns.id,
    tenantId: customerReturns.tenantId,
    legalEntityId: customerReturns.legalEntityId,
  },
  order: { newest: customerReturns.requestedOn },
  search: numberText(customerReturns),
  fields: {
    customer: { ...customer, column: orders.customerId, beside: ofOrder },
    order: { kind: "reference", target: "sales.order", column: customerReturns.orderId },
    status: {
      kind: "choice",
      options: {
        requested: sql`${customerReturns.status} = 'requested'`,
        accepted: sql`${customerReturns.status} = 'accepted'`,
        closed: sql`${customerReturns.status} = 'closed'`,
        cancelled: sql`${customerReturns.status} = 'cancelled'`,
      },
    },
    origin: {
      kind: "choice",
      options: {
        difference: sql`${customerReturns.origin} = 'difference'`,
        customer: sql`${customerReturns.origin} = 'customer'`,
      },
    },
    requested_on: { kind: "date", column: customerReturns.requestedOn },
    accepted_on: { kind: "date", nullable: true, column: customerReturns.acceptedOn },
  },
  ranked: {},
  lines: {
    ...product,
    table: customerReturnLines,
    beside: {
      table: orderLines,
      on: sql`${orderLines.tenantId} = ${customerReturnLines.tenantId} and ${orderLines.id} = ${customerReturnLines.orderLineId}`,
    },
    tenantId: customerReturnLines.tenantId,
    documentId: customerReturnLines.returnId,
    id: customerReturnLines.orderLineId,
    product: orderLines.itemId,
    quantity: customerReturnLines.quantity,
    description: orderLines.description,
  },
  page: (db, { where, orderBy, limit, position }) =>
    db
      .select({
        document: {
          id: customerReturns.id,
          number: customerReturns.number,
          customerId: customers.id,
          customerName: customers.name,
          orderId: customerReturns.orderId,
          deliveryId: customerReturns.deliveryId,
          origin: customerReturns.origin,
          status: customerReturns.status,
          requestedOn: customerReturns.requestedOn,
          acceptedOn: customerReturns.acceptedOn,
        },
        position,
      })
      .from(customerReturns)
      .innerJoin(
        orders,
        and(eq(orders.tenantId, customerReturns.tenantId), eq(orders.id, customerReturns.orderId)),
      )
      .innerJoin(
        customers,
        and(eq(customers.tenantId, orders.tenantId), eq(customers.id, orders.customerId)),
      )
      .where(where)
      .orderBy(...orderBy)
      .limit(limit),
})

const documentType = "sales.customer"

const customersList = Effect.gen(function* () {
  const customFields = yield* CustomFieldService
  const balances = yield* PartyBalances

  const list = yield* documentList({
    name: "sales.customer_list",
    read: SalesCapabilities.customerRead,
    documents: {
      table: customers,
      id: customers.id,
      tenantId: customers.tenantId,
      legalEntityId: customers.legalEntityId,
    },
    order: { named: customers.name },
    search: customerSearchText(customers),
    fields: (scope) =>
      Effect.map(
        balanceField(balances, scope, { side: "receivable", party: customers.partyId }),
        (balance) => ({
          group: {
            kind: "reference",
            target: "sales.customer_group",
            nullable: true,
            column: customers.customerGroupId,
          },
          price_list: {
            kind: "reference",
            target: "sales.price_list",
            nullable: true,
            column: customers.priceListId,
          },
          credit_limit: { kind: "money", nullable: true, column: customers.creditLimit },
          created: { kind: "date", column: customers.createdAt, instant: true },
          ...balance,
        }),
      ),
    ranked: { group: customers.customerGroupId, price_list: customers.priceListId },
    custom: {
      fields: (tenantId) => customFields.listFilters({ tenantId, documentType }),
      match: (question) => customFields.matchDocuments({ ...question, documentType }),
    },
    page: (db, { where, orderBy, limit, position }) =>
      db
        .select({
          document: {
            id: customers.id,
            name: customers.name,
            email: customers.email,
            partyId: customers.partyId,
            customerGroupId: customers.customerGroupId,
            customerGroupName: customerGroups.name,
            priceListId: customers.priceListId,
            creditLimit: customers.creditLimit,
          },
          position,
        })
        .from(customers)
        .leftJoin(
          customerGroups,
          and(
            eq(customerGroups.tenantId, customers.tenantId),
            eq(customerGroups.id, customers.customerGroupId),
          ),
        )
        .where(where)
        .orderBy(...orderBy)
        .limit(limit),
  })

  return yield* withBalances(list, "receivable")
})

export const SalesListsLive = Layer.effect(
  SalesLists,
  Effect.all({
    orders: ordersList,
    quotations: quotationsList,
    deliveries: deliveriesList,
    returns: returnsList,
    customers: customersList,
  }),
)
