import { and, asc, eq, inArray, lte, sql } from "drizzle-orm"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  customers,
  orderLines,
  deliveryLines,
  orders,
  priceListItems,
  priceLists,
  quotations,
  customerSearchText,
} from "../../../../db/schema/sales.ts"
import {
  Database,
  type DrizzleTransaction,
  DatabaseFailure,
  isDatabaseConstraint,
  omitUndefined,
  wordsMatch,
} from "../../../../framework/foundation/mod.ts"
import { requireActiveProducts } from "../../product/mod.ts"
import { EventIdempotencyConflict } from "../../../../framework/modules/messaging/mod.ts"
import { orderPricing } from "./order-approval.ts"
import { pricesInEffect } from "./price-plan.ts"
import type {
  CancelConfirmedOrderCommand,
  ConfirmOrderCommand,
  CreateCustomerCommand,
  CreateOrderCommand,
  CreateQuotationCommand,
  GetConfirmedOrderTotalCommand,
  GetCustomerCommand,
  GetOrderCommand,
  GetQuotationCommand,
  ListCustomersCommand,
  ListOrdersCommand,
  ListQuotationsCommand,
  SalesOrder,
} from "./contract.ts"
import {
  CustomerAlreadyExists,
  CustomerNotFound,
  QuotationCustomerMismatch,
  QuotationNotFound,
  SalesPriceCurrencyConflict,
  SalesPriceCurrencyRequired,
  SalesOrderConfirmationIdempotencyConflict,
} from "./errors.ts"
import {
  CancellationDecision,
  ConfirmationDecision,
  decideCancellation,
  decideConfirmation,
  quotationBelongsToCustomer,
} from "./order-lifecycle.ts"
import { canonicalEmail } from "./derived-ids.ts"
import { orderValue } from "./obligations.ts"
import { priceCurrencyConflict } from "./quotation.ts"
import { OrderReceivableTerms } from "./receivable-terms.ts"
import type {
  CreditCheck,
  CreditContext,
  EntityFilter,
  MayUseEntity,
  NumberOrder,
  SalesStore,
} from "./store.ts"
import {
  CancellationMutation,
  ConfirmationMutation,
  ConfirmedTotalLookup,
  deriveTotal,
  OrderCreation,
  toSalesOrder,
} from "./store.ts"

const customerSelection = {
  id: customers.id,
  tenantId: customers.tenantId,
  name: customers.name,
  email: customers.email,
}

const quotationSelection = {
  id: quotations.id,
  tenantId: quotations.tenantId,
  customerId: quotations.customerId,
  status: quotations.status,
  number: quotations.number,
  total: quotations.total,
}

const orderSelection = {
  id: orders.id,
  tenantId: orders.tenantId,
  customerId: orders.customerId,
  quotationId: orders.quotationId,
  status: orders.status,
  number: orders.number,
  confirmedAt: orders.confirmedAt,
  total: orders.total,
  currency: orders.currency,
}

const orderLineSelection = {
  id: orderLines.id,
  orderId: orderLines.orderId,
  itemId: orderLines.itemId,
  quantity: orderLines.quantity,
  unitPrice: orderLines.unitPrice,
  description: orderLines.description,
}

/** The legal entity of a customer, for a document drafted for them; null when they have none. */
const legalEntityOfCustomer = (tenantId: string, customerId: string) =>
  sql<string | null>`(select ${customers.legalEntityId} from ${customers}
    where ${customers.tenantId} = ${tenantId} and ${customers.id} = ${customerId})`

type SalesOrderLineRow = {
  readonly id: string
  readonly orderId: string
  readonly itemId: string
  readonly quantity: string
  readonly unitPrice: string
}

export const makeSalesPostgresStore = Effect.fn("Sales.makePostgresStore")(function* () {
  const receivableTerms = yield* OrderReceivableTerms
  const database = yield* Database
  const clock = yield* Clock.Clock
  const now = () => new Date(clock.currentTimeMillisUnsafe())

  const listCustomers = Effect.fn("SalesStore.listCustomers")(function* (
    decoded: ListCustomersCommand,
    filter: EntityFilter,
  ) {
    return yield* database.query(
      (db) =>
        db
          .select(customerSelection)
          .from(customers)
          .where(
            and(
              eq(customers.tenantId, decoded.tenantId),
              filter.within(customers.legalEntityId),
              decoded.ids === undefined ? undefined : inArray(customers.id, [...decoded.ids]),
              decoded.search === undefined
                ? undefined
                : wordsMatch(customerSearchText(customers), decoded.search),
            ),
          )
          .orderBy(asc(customers.name), asc(customers.id))
          .limit(decoded.limit ?? 200),
      "sales.customer.list",
    )
  })

  const getCustomer = Effect.fn("SalesStore.getCustomer")(function* (decoded: GetCustomerCommand) {
    const rows = yield* database.query(
      (db) =>
        db
          .select({ record: customerSelection, legalEntityId: customers.legalEntityId })
          .from(customers)
          .where(
            and(eq(customers.tenantId, decoded.tenantId), eq(customers.id, decoded.customerId)),
          )
          .limit(1),
      "sales.customer.get",
    )

    return rows[0]
  })

  const listQuotations = Effect.fn("SalesStore.listQuotations")(function* (
    decoded: ListQuotationsCommand,
    filter: EntityFilter,
  ) {
    return yield* database.query(
      (db) =>
        db
          .select(quotationSelection)
          .from(quotations)
          .where(
            and(
              eq(quotations.tenantId, decoded.tenantId),
              filter.within(quotations.legalEntityId),
              decoded.customerId === undefined
                ? undefined
                : eq(quotations.customerId, decoded.customerId),
              decoded.status === undefined ? undefined : eq(quotations.status, decoded.status),
            ),
          )
          .orderBy(asc(quotations.id))
          .limit(decoded.limit ?? 200),
      "sales.quotation.list",
    )
  })

  const getQuotation = Effect.fn("SalesStore.getQuotation")(function* (
    decoded: GetQuotationCommand,
  ) {
    const rows = yield* database.query(
      (db) =>
        db
          .select({ record: quotationSelection, legalEntityId: quotations.legalEntityId })
          .from(quotations)
          .where(
            and(eq(quotations.tenantId, decoded.tenantId), eq(quotations.id, decoded.quotationId)),
          )
          .limit(1),
      "sales.quotation.get",
    )

    return rows[0]
  })

  const listOrders = Effect.fn("SalesStore.listOrders")(function* (
    decoded: ListOrdersCommand,
    filter: EntityFilter,
  ) {
    const rows = yield* database.query(
      (db) =>
        db
          .select(orderSelection)
          .from(orders)
          .where(
            and(
              eq(orders.tenantId, decoded.tenantId),
              filter.within(orders.legalEntityId),
              decoded.customerId === undefined
                ? undefined
                : eq(orders.customerId, decoded.customerId),
              decoded.status === undefined ? undefined : eq(orders.status, decoded.status),
              decoded.quotationId === undefined
                ? undefined
                : eq(orders.quotationId, decoded.quotationId),
            ),
          )
          .orderBy(asc(orders.id))
          .limit(decoded.limit ?? 200),
      "sales.order.list",
    )

    if (rows.length === 0) return []

    const lines = yield* database.query(
      (db) =>
        db
          .select(orderLineSelection)
          .from(orderLines)
          .where(
            and(
              eq(orderLines.tenantId, decoded.tenantId),
              inArray(
                orderLines.orderId,
                rows.map((row) => row.id),
              ),
            ),
          )
          .orderBy(asc(orderLines.orderId), asc(orderLines.id)),
      "sales.order.lines.list",
    )

    const linesByOrder = new Map<string, Array<SalesOrderLineRow>>()

    for (const line of lines) {
      const orderLinesForOrder = linesByOrder.get(line.orderId) ?? []
      orderLinesForOrder.push(line)
      linesByOrder.set(line.orderId, orderLinesForOrder)
    }

    return rows.map((row) => toSalesOrder(row, linesByOrder.get(row.id) ?? []))
  })

  const getOrder = Effect.fn("SalesStore.getOrder")(function* (decoded: GetOrderCommand) {
    const rows = yield* database.query(
      (db) =>
        db
          .select({ ...orderSelection, legalEntityId: orders.legalEntityId })
          .from(orders)
          .where(and(eq(orders.tenantId, decoded.tenantId), eq(orders.id, decoded.orderId)))
          .limit(1),
      "sales.order.get",
    )

    const row = rows[0]

    if (row === undefined) return undefined

    const lines = yield* database.query(
      (db) =>
        db
          .select(orderLineSelection)
          .from(orderLines)
          .where(
            and(eq(orderLines.tenantId, decoded.tenantId), eq(orderLines.orderId, decoded.orderId)),
          )
          .orderBy(asc(orderLines.id)),
      "sales.order.lines.get",
    )

    return { record: toSalesOrder(row, lines), legalEntityId: row.legalEntityId }
  })

  const createCustomer = Effect.fn("SalesStore.createCustomer")(function* (
    decoded: CreateCustomerCommand,
  ) {
    const email = canonicalEmail(decoded.email)

    const rows = yield* database
      .query(
        (db) =>
          db
            .insert(customers)
            .values({
              tenantId: decoded.tenantId,
              name: decoded.name.trim(),
              email,
            })
            .returning(customerSelection),
        "sales.customer.create",
      )
      .pipe(
        Effect.mapError((error) =>
          isDatabaseConstraint(error, "customers_tenant_email_key")
            ? new CustomerAlreadyExists({ tenantId: decoded.tenantId, email })
            : error,
        ),
      )

    return rows[0]!
  })

  const createQuotation = Effect.fn("SalesStore.createQuotation")(function* (
    decoded: CreateQuotationCommand,
  ) {
    const rows = yield* database
      .query(
        (db) =>
          db
            .insert(quotations)
            .values({
              tenantId: decoded.tenantId,
              customerId: decoded.customerId,
              legalEntityId: legalEntityOfCustomer(decoded.tenantId, decoded.customerId),
              total: decoded.total,
              createdBy: decoded.principal.userAccountId,
            })
            .returning(quotationSelection),
        "sales.quotation.create",
      )
      .pipe(
        Effect.mapError((error) =>
          isDatabaseConstraint(error, "quotations_tenant_customer_fkey", "23503")
            ? new CustomerNotFound({ tenantId: decoded.tenantId, customerId: decoded.customerId })
            : error,
        ),
      )

    return rows[0]!
  })

  const resolveUndeclaredCurrency = async (tx: DrizzleTransaction, decoded: CreateOrderCommand) => {
    const [customer] = await tx
      .select({ partyId: customers.partyId })
      .from(customers)
      .where(and(eq(customers.tenantId, decoded.tenantId), eq(customers.id, decoded.customerId)))
      .for("share")

    return customer?.partyId != null
      ? OrderCreation.PricingCurrencyRequired()
      : { currency: undefined }
  }

  const resolveOrderCurrency = async (tx: DrizzleTransaction, decoded: CreateOrderCommand) => {
    let currency = decoded.currency

    if (decoded.quotationId !== undefined) {
      const [quotation] = await tx
        .select({ customerId: quotations.customerId, currency: quotations.currency })
        .from(quotations)
        .where(
          and(eq(quotations.tenantId, decoded.tenantId), eq(quotations.id, decoded.quotationId)),
        )
        .for("update")

      if (quotation !== undefined && !quotationBelongsToCustomer(quotation, decoded.customerId)) {
        return OrderCreation.QuotationCustomerMismatch()
      }

      const conflict = priceCurrencyConflict(currency, quotation?.currency)

      if (conflict !== undefined) return OrderCreation.PricingCurrencyConflict(conflict)

      currency = quotation?.currency ?? currency
    }

    return currency === undefined ? resolveUndeclaredCurrency(tx, decoded) : { currency }
  }

  /** What the customer's price list asks today, when it is in the currency of the order. */
  const listedPrices = async (
    tx: DrizzleTransaction,
    { tenantId, customerId, lines }: CreateOrderCommand,
    currency: string | undefined,
  ) => {
    if (currency === undefined) return new Map<string, string>()
    const today = now().toISOString().slice(0, 10)

    const rows = await tx
      .select({
        productId: priceListItems.productId,
        effectiveFrom: priceListItems.effectiveFrom,
        effectiveTo: priceListItems.effectiveTo,
        unitPrice: priceListItems.unitPrice,
      })
      .from(customers)
      .innerJoin(
        priceLists,
        and(
          eq(priceLists.tenantId, customers.tenantId),
          eq(priceLists.id, customers.priceListId),
          eq(priceLists.currency, currency),
        ),
      )
      .innerJoin(
        priceListItems,
        and(
          eq(priceListItems.tenantId, priceLists.tenantId),
          eq(priceListItems.priceListId, priceLists.id),
          inArray(
            priceListItems.productId,
            lines.map(({ itemId }) => itemId),
          ),
          lte(priceListItems.effectiveFrom, today),
        ),
      )
      .where(and(eq(customers.tenantId, tenantId), eq(customers.id, customerId)))

    return pricesInEffect(rows, today)
  }

  const createOrder = Effect.fn("SalesStore.createOrder")(function* (decoded: CreateOrderCommand) {
    // An order from a quotation keeps a promise that was made while the product was used.
    if (decoded.quotationId === undefined) {
      yield* requireActiveProducts(
        database,
        decoded.tenantId,
        decoded.lines.map(({ itemId }) => itemId),
      )
    }

    const result = yield* database
      .transaction(async (tx) => {
        const pricing = await resolveOrderCurrency(tx, decoded)

        if ("_tag" in pricing) return pricing

        const [order] = await tx
          .insert(orders)
          .values({
            ...orderPricing(decoded.lines, await listedPrices(tx, decoded, pricing.currency)),
            createdBy: decoded.principal.userAccountId,
            tenantId: decoded.tenantId,
            customerId: decoded.customerId,
            quotationId: decoded.quotationId,
            legalEntityId: legalEntityOfCustomer(decoded.tenantId, decoded.customerId),
            currency: pricing.currency,
            total: deriveTotal(decoded.lines),
          })
          .returning(orderSelection)

        const lines = await tx
          .insert(orderLines)
          .values(
            decoded.lines.map((line) => ({
              tenantId: decoded.tenantId,
              orderId: order!.id,
              itemId: line.itemId,
              quantity: line.quantity,
              unitPrice: line.unitPrice,
              description: line.description ?? null,
            })),
          )
          .returning(orderLineSelection)

        return OrderCreation.Created({ order: toSalesOrder(order!, lines) })
      }, "sales.order.create")
      .pipe(
        Effect.mapError((error) => {
          if (isDatabaseConstraint(error, "orders_tenant_customer_fkey", "23503")) {
            return new CustomerNotFound({
              tenantId: decoded.tenantId,
              customerId: decoded.customerId,
            })
          }

          if (
            decoded.quotationId !== undefined &&
            isDatabaseConstraint(error, "orders_tenant_quotation_fkey", "23503")
          ) {
            return new QuotationNotFound({
              tenantId: decoded.tenantId,
              quotationId: decoded.quotationId,
            })
          }

          if (
            decoded.quotationId !== undefined &&
            isDatabaseConstraint(error, "orders_tenant_quotation_customer_fkey", "23503")
          ) {
            return new QuotationCustomerMismatch({
              tenantId: decoded.tenantId,
              quotationId: decoded.quotationId,
              customerId: decoded.customerId,
            })
          }

          return error
        }),
      )

    return yield* OrderCreation.$match(result, {
      QuotationCustomerMismatch: () =>
        Effect.fail(
          new QuotationCustomerMismatch({
            tenantId: decoded.tenantId,
            quotationId: decoded.quotationId!,
            customerId: decoded.customerId,
          }),
        ),
      PricingCurrencyConflict: ({ currency, expectedCurrency }) =>
        Effect.fail(new SalesPriceCurrencyConflict({ currency, expectedCurrency })),
      PricingCurrencyRequired: () => Effect.fail(new SalesPriceCurrencyRequired({})),
      Created: ({ order }) => Effect.succeed(order),
    })
  })

  const confirmOrder = Effect.fn("SalesStore.confirmOrder")(function* (
    decoded: ConfirmOrderCommand,
    append: (
      order: SalesOrder,
    ) => Effect.Effect<unknown, EventIdempotencyConflict | DatabaseFailure | Schema.SchemaError>,
    checkCredit: CreditCheck,
    numberOrder: NumberOrder,
  ) {
    return yield* database
      .withTransaction(
        Effect.gen(function* () {
          // Locking the customer makes two confirmations for them run one after the other, so the
          // second sees the first order as committed.
          const credit = yield* database.transaction(async (tx) => {
            const [row] = await tx
              .select({
                status: orders.status,
                total: orders.total,
                customerId: orders.customerId,
                creditLimit: customers.creditLimit,
                invoiceBasis: customers.invoiceBasis,
                partyId: customers.partyId,
                legalEntityId: customers.legalEntityId,
                orderLegalEntityId: orders.legalEntityId,
              })
              .from(orders)
              .innerJoin(
                customers,
                and(eq(customers.tenantId, orders.tenantId), eq(customers.id, orders.customerId)),
              )
              .where(and(eq(orders.tenantId, decoded.tenantId), eq(orders.id, decoded.orderId)))
              .for("update", { of: customers })

            if (row === undefined) return undefined

            const confirmedOrders = await tx
              .select({ id: orders.id, total: orderValue })
              .from(orders)
              .where(
                and(
                  eq(orders.tenantId, decoded.tenantId),
                  eq(orders.customerId, row.customerId),
                  eq(orders.status, "confirmed"),
                ),
              )

            return { ...row, confirmedOrders } satisfies CreditContext
          }, "sales.order.credit_context")

          if (credit !== undefined) yield* checkCredit(credit)

          // The order stays locked from this read to the update below, so deciding, numbering,
          // and updating are one step of the confirmation transaction.
          const decided = yield* database.transaction(async (tx) => {
            const [row] = await tx
              .select({
                ...orderSelection,
                legalEntityId: orders.legalEntityId,
                confirmationIdempotencyKey: orders.confirmationIdempotencyKey,
              })
              .from(orders)
              .where(and(eq(orders.tenantId, decoded.tenantId), eq(orders.id, decoded.orderId)))
              .for("update")

            if (row === undefined) return ConfirmationMutation.NotFound()

            const lines = await tx
              .select(orderLineSelection)
              .from(orderLines)
              .where(and(eq(orderLines.tenantId, decoded.tenantId), eq(orderLines.orderId, row.id)))

            const current = toSalesOrder(row, lines)

            const decision = decideConfirmation(row, decoded.idempotencyKey)

            const settled = ConfirmationDecision.$match(decision, {
              Confirm: () => undefined,
              Existing: () => ConfirmationMutation.Existing({ order: current }),
              IdempotencyConflict: () => ConfirmationMutation.IdempotencyConflict(),
              InvalidState: ({ status }) => ConfirmationMutation.InvalidState({ status }),
            })

            return (
              settled ?? {
                lines,
                current,
                legalEntityId: row.legalEntityId ?? credit?.legalEntityId ?? null,
              }
            )
          }, "sales.order.confirm.decide")

          if (!("lines" in decided)) return decided

          const confirmedAt = now()
          const number = yield* numberOrder(decided.current, decided.legalEntityId, confirmedAt)

          const terms =
            credit?.partyId == null
              ? undefined
              : yield* receivableTerms.read(decoded.tenantId, credit.partyId)

          const mutation = yield* database.transaction(async (tx) => {
            const [confirmed] = await tx
              .update(orders)
              .set({
                status: "confirmed",
                confirmationIdempotencyKey: decoded.idempotencyKey,
                number,
                legalEntityId: decided.legalEntityId,
                confirmedAt,
                receivableTermId: terms?.termId,
                receivableTermName: terms?.name,
                receivableNetDays: terms?.netDays,
                ...omitUndefined({ invoiceBasis: credit?.invoiceBasis }),
                updatedAt: confirmedAt,
              })
              .where(
                and(
                  eq(orders.tenantId, decoded.tenantId),
                  eq(orders.id, decoded.orderId),
                  eq(orders.status, "draft"),
                ),
              )
              .returning(orderSelection)

            return ConfirmationMutation.Confirmed({
              order: toSalesOrder(confirmed!, decided.lines),
            })
          }, "sales.order.confirm")

          if (ConfirmationMutation.$is("Confirmed")(mutation)) yield* append(mutation.order)

          return mutation
        }),
        "sales.order.confirm.atomic",
      )
      .pipe(
        Effect.mapError((error) =>
          isDatabaseConstraint(error, "orders_tenant_confirmation_idempotency_key")
            ? new SalesOrderConfirmationIdempotencyConflict({
                tenantId: decoded.tenantId,
                orderId: decoded.orderId,
                idempotencyKey: decoded.idempotencyKey,
              })
            : error,
        ),
      )
  })

  const cancelConfirmedOrder = Effect.fn("SalesStore.cancelConfirmedOrder")(function* (
    decoded: CancelConfirmedOrderCommand,
    mayChange: MayUseEntity,
  ) {
    const cancel = async (tx: DrizzleTransaction, row: Parameters<typeof toSalesOrder>[0]) => {
      const lines = await tx
        .select(orderLineSelection)
        .from(orderLines)
        .where(and(eq(orderLines.tenantId, decoded.tenantId), eq(orderLines.orderId, row.id)))

      const decision = decideCancellation(row.status)

      const settled = CancellationDecision.$match(decision, {
        Cancel: () => undefined,
        AlreadyCancelled: () => CancellationMutation.Cancelled({ order: toSalesOrder(row, lines) }),
        InvalidState: ({ status }) => CancellationMutation.InvalidState({ status }),
      })

      if (settled !== undefined) return settled

      const [delivery] = await tx
        .select({ id: deliveryLines.deliveryId })
        .from(deliveryLines)
        .where(and(eq(deliveryLines.tenantId, decoded.tenantId), eq(deliveryLines.orderId, row.id)))
        .limit(1)

      if (delivery !== undefined) return CancellationMutation.HasDeliveries()

      const [cancelled] = await tx
        .update(orders)
        .set({ status: "cancelled", updatedAt: now() })
        .where(
          and(
            eq(orders.tenantId, decoded.tenantId),
            eq(orders.id, decoded.orderId),
            eq(orders.status, "confirmed"),
          ),
        )
        .returning(orderSelection)

      return CancellationMutation.Cancelled({ order: toSalesOrder(cancelled!, lines) })
    }

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const [row] = yield* database.query(
          (db) =>
            db
              .select({ ...orderSelection, legalEntityId: orders.legalEntityId })
              .from(orders)
              .where(and(eq(orders.tenantId, decoded.tenantId), eq(orders.id, decoded.orderId)))
              .for("update"),
          "sales.order.cancel.lookup",
        )

        if (row === undefined) return CancellationMutation.NotFound()

        yield* mayChange(row.legalEntityId)

        return yield* database.transaction((tx) => cancel(tx, row), "sales.order.cancel")
      }),
      "sales.order.cancel.atomic",
    )
  })

  const getConfirmedOrderTotal = Effect.fn("SalesStore.getConfirmedOrderTotal")(function* (
    decoded: GetConfirmedOrderTotalCommand,
  ) {
    const rows = yield* database.query(
      (db) =>
        db
          .select({
            status: orders.status,
            confirmedAt: orders.confirmedAt,
            total: orders.total,
            legalEntityId: orders.legalEntityId,
          })
          .from(orders)
          .where(and(eq(orders.tenantId, decoded.tenantId), eq(orders.id, decoded.orderId)))
          .for("update"),
      "sales.order.confirmed_total.lookup",
    )

    const row = rows[0]

    return row === undefined
      ? ConfirmedTotalLookup.NotFound()
      : ConfirmedTotalLookup.Found({
          total: row.total,
          status: row.status,
          confirmedAt: row.confirmedAt?.toISOString() ?? null,
          legalEntityId: row.legalEntityId,
        })
  })

  return {
    listCustomers,
    getCustomer,
    listQuotations,
    getQuotation,
    listOrders,
    getOrder,
    createCustomer,
    createQuotation,
    createOrder,
    confirmOrder,
    cancelConfirmedOrder,
    getConfirmedOrderTotal,
  } satisfies SalesStore
})()
