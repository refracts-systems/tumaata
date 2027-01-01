import * as Effect from "effect/Effect"

import { DatabaseFailure, uuidv7, matchesWords } from "../../../../framework/foundation/mod.ts"
import { EventIdempotencyConflict } from "../../../../framework/modules/messaging/mod.ts"
import type {
  CancelConfirmedOrderCommand,
  ConfirmOrderCommand,
  CreateCustomerCommand,
  CreateOrderCommand,
  CreateQuotationCommand,
  Customer,
  GetConfirmedOrderTotalCommand,
  GetCustomerCommand,
  GetOrderCommand,
  GetQuotationCommand,
  ListCustomersCommand,
  ListOrdersCommand,
  ListQuotationsCommand,
  Quotation,
  SalesOrder,
} from "./contract.ts"
import {
  CustomerAlreadyExists,
  CustomerNotFound,
  QuotationCustomerMismatch,
  QuotationNotFound,
  SalesDocumentIdInUse,
} from "./errors.ts"
import {
  CancellationDecision,
  ConfirmationDecision,
  decideCancellation,
  decideConfirmation,
  quotationBelongsToCustomer,
} from "./order-lifecycle.ts"
import { canonicalEmail } from "./derived-ids.ts"
import type {
  CreditCheck,
  EntityFilter,
  MayUseEntity,
  NumberOrder,
  Owned,
  SalesStore,
} from "./store.ts"
import {
  CancellationMutation,
  ConfirmationMutation,
  ConfirmedTotalLookup,
  deriveTotal,
} from "./store.ts"

const memoryLegalEntityId = "00000000-0000-4000-8000-0000000000e1"

// A memory customer carries no Party, so no memory record has a legal entity: only a reader of the
// whole tenant sees one.
const owned = <A>(record: A): Owned<A> => ({ record, legalEntityId: null })

export const makeSalesMemoryStore = (): SalesStore => {
  const customers = new Map<string, Customer>()
  const quotations = new Map<string, Quotation>()
  const orders = new Map<string, SalesOrder>()
  /** What each order said when it was created, to know it again. */
  const orderWrites = new Map<string, string>()
  const keys = new Map<string, string>()
  const id = uuidv7

  const listCustomers = Effect.fn("SalesStore.memory.listCustomers")(
    (input: ListCustomersCommand, filter: EntityFilter) =>
      Effect.sync(() => {
        if (!filter.wholeTenant) return []

        return Array.from(customers.values())
          .filter((customer) => customer.tenantId === input.tenantId)
          .filter(
            (customer) =>
              input.search === undefined ||
              matchesWords(input.search, customer.name, customer.email),
          )
          .sort(
            (left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id),
          )
          .slice(0, input.limit ?? 200)
      }),
  )

  const getCustomer = Effect.fn("SalesStore.memory.getCustomer")((input: GetCustomerCommand) =>
    Effect.sync(() => {
      const customer = customers.get(input.customerId)

      return customer?.tenantId === input.tenantId ? owned(customer) : undefined
    }),
  )

  const listQuotations = Effect.fn("SalesStore.memory.listQuotations")(
    (input: ListQuotationsCommand, filter: EntityFilter) =>
      Effect.sync(() =>
        Array.from(quotations.values())
          .filter((quotation) => filter.wholeTenant && quotation.tenantId === input.tenantId)
          .filter(
            (quotation) =>
              input.customerId === undefined || quotation.customerId === input.customerId,
          )
          .filter((quotation) => input.status === undefined || quotation.status === input.status)
          .sort((left, right) => left.id.localeCompare(right.id))
          .slice(0, input.limit ?? 200),
      ),
  )

  const getQuotation = Effect.fn("SalesStore.memory.getQuotation")((input: GetQuotationCommand) =>
    Effect.sync(() => {
      const quotation = quotations.get(input.quotationId)

      return quotation?.tenantId === input.tenantId ? owned(quotation) : undefined
    }),
  )

  const listOrders = Effect.fn("SalesStore.memory.listOrders")(
    (input: ListOrdersCommand, filter: EntityFilter) =>
      Effect.sync(() =>
        Array.from(orders.values())
          .filter((order) => filter.wholeTenant && order.tenantId === input.tenantId)
          .filter(
            (order) => input.customerId === undefined || order.customerId === input.customerId,
          )
          .filter((order) => input.status === undefined || order.status === input.status)
          .filter(
            (order) => input.quotationId === undefined || order.quotationId === input.quotationId,
          )
          .sort((left, right) => left.id.localeCompare(right.id))
          .slice(0, input.limit ?? 200),
      ),
  )

  const getOrder = Effect.fn("SalesStore.memory.getOrder")((input: GetOrderCommand) =>
    Effect.sync(() => {
      const order = orders.get(input.orderId)

      return order?.tenantId === input.tenantId ? owned(order) : undefined
    }),
  )

  const createCustomer = Effect.fn("SalesStore.memory.createCustomer")(function* (
    input: CreateCustomerCommand,
  ) {
    const email = canonicalEmail(input.email)

    if ([...customers.values()].some((x) => x.tenantId === input.tenantId && x.email === email)) {
      return yield* Effect.fail(new CustomerAlreadyExists({ tenantId: input.tenantId, email }))
    }

    const customer = { id: id(), tenantId: input.tenantId, name: input.name.trim(), email }
    customers.set(customer.id, customer)

    return customer
  })

  const createQuotation = Effect.fn("SalesStore.memory.createQuotation")(function* (
    input: CreateQuotationCommand,
  ) {
    if (customers.get(input.customerId)?.tenantId !== input.tenantId) {
      return yield* Effect.fail(
        new CustomerNotFound({ tenantId: input.tenantId, customerId: input.customerId }),
      )
    }

    const quotation = {
      id: id(),
      tenantId: input.tenantId,
      customerId: input.customerId,
      status: "draft" as const,
      number: null,
      total: input.total,
    }

    quotations.set(quotation.id, quotation)

    return quotation
  })

  /** The order this id names, when this write made it; undefined when nothing has the id. */
  const orderWrittenAs = Effect.fnUntraced(function* (
    { tenantId, orderId }: CreateOrderCommand,
    hash: string,
  ) {
    const written = orderId === undefined ? undefined : orders.get(orderId)

    if (written === undefined) return undefined

    return written.tenantId === tenantId && orderWrites.get(written.id) === hash
      ? written
      : yield* Effect.fail(new SalesDocumentIdInUse({ tenantId, documentId: written.id }))
  })

  /** The quotation an order names is one of its tenant and its customer. */
  const requireQuotationOf = Effect.fnUntraced(function* (input: CreateOrderCommand) {
    if (input.quotationId !== undefined) {
      const quotation = quotations.get(input.quotationId)

      if (quotation?.tenantId !== input.tenantId) {
        return yield* Effect.fail(
          new QuotationNotFound({ tenantId: input.tenantId, quotationId: input.quotationId }),
        )
      }

      if (!quotationBelongsToCustomer(quotation, input.customerId)) {
        return yield* Effect.fail(
          new QuotationCustomerMismatch({
            tenantId: input.tenantId,
            quotationId: input.quotationId,
            customerId: input.customerId,
          }),
        )
      }
    }
  })

  const createOrder = Effect.fn("SalesStore.memory.createOrder")(function* (
    input: CreateOrderCommand,
    hash: string,
  ) {
    const written = yield* orderWrittenAs(input, hash)

    if (written !== undefined) return written

    if (customers.get(input.customerId)?.tenantId !== input.tenantId) {
      return yield* Effect.fail(
        new CustomerNotFound({ tenantId: input.tenantId, customerId: input.customerId }),
      )
    }

    yield* requireQuotationOf(input)

    const draft = {
      id: input.orderId ?? id(),
      tenantId: input.tenantId,
      customerId: input.customerId,
      quotationId: input.quotationId ?? null,
      status: "draft",
      number: null,
      confirmedAt: null,
      total: deriveTotal(input.lines),
      lines: input.lines,
    } satisfies SalesOrder

    const order = input.currency === undefined ? draft : { ...draft, currency: input.currency }

    orders.set(order.id, order)
    orderWrites.set(order.id, hash)

    return order
  })

  const confirmOrder = Effect.fn("SalesStore.memory.confirmOrder")(function* (
    input: ConfirmOrderCommand,
    append: (
      order: SalesOrder,
      legalEntityId: string | null,
    ) => Effect.Effect<
      unknown,
      EventIdempotencyConflict | DatabaseFailure | import("effect/Schema").SchemaError
    >,
    checkCredit: CreditCheck,
    numberOrder: NumberOrder,
  ) {
    const order = orders.get(input.orderId)

    if (order?.tenantId !== input.tenantId) return ConfirmationMutation.NotFound()

    // A memory customer has no credit limit and a memory order no legal entity.
    yield* checkCredit({
      status: order.status,
      total: order.total,
      currency: order.currency ?? null,
      customerId: order.customerId,
      creditLimit: null,
      partyId: null,
      legalEntityId: null,
      orderLegalEntityId: null,
      confirmedOrders: [],
    })

    const decision = decideConfirmation(
      { status: order.status, confirmationIdempotencyKey: keys.get(order.id) ?? null },
      input.idempotencyKey,
    )

    // PostgreSQL holds a confirmation key unique per tenant
    // (`orders_tenant_confirmation_idempotency_key`); reusing it for another order conflicts.
    const keyHeldByAnotherOrder = [...keys].some(
      ([orderId, key]) =>
        key === input.idempotencyKey &&
        orderId !== order.id &&
        orders.get(orderId)?.tenantId === input.tenantId,
    )

    const settled = ConfirmationDecision.$match(decision, {
      Confirm: () =>
        keyHeldByAnotherOrder ? ConfirmationMutation.IdempotencyConflict() : undefined,
      Existing: () => ConfirmationMutation.Existing({ order }),
      IdempotencyConflict: () => ConfirmationMutation.IdempotencyConflict(),
      InvalidState: ({ status }) => ConfirmationMutation.InvalidState({ status }),
    })

    if (settled !== undefined) return settled

    const confirmedAt = new Date()

    // A memory customer carries no Party, so every memory order is numbered in one fixed legal
    // entity; PostgreSQL takes it from the order or its customer and rejects a customer without one.
    const number = yield* numberOrder(order, memoryLegalEntityId, confirmedAt)

    const confirmed = {
      ...order,
      status: "confirmed" as const,
      number,
      confirmedAt: confirmedAt.toISOString(),
    }

    yield* append(confirmed, memoryLegalEntityId)
    orders.set(order.id, confirmed)
    keys.set(order.id, input.idempotencyKey)

    return ConfirmationMutation.Confirmed({ order: confirmed })
  })

  const cancelConfirmedOrder = Effect.fn("SalesStore.memory.cancelConfirmedOrder")(
    (input: CancelConfirmedOrderCommand, mayChange: MayUseEntity) =>
      Effect.gen(function* () {
        const order = orders.get(input.orderId)

        if (order?.tenantId !== input.tenantId) return CancellationMutation.NotFound()

        yield* mayChange(null)

        const decision = decideCancellation(order.status)

        const settled = CancellationDecision.$match(decision, {
          Cancel: () => undefined,
          AlreadyCancelled: () => CancellationMutation.Cancelled({ order }),
          InvalidState: ({ status }) => CancellationMutation.InvalidState({ status }),
        })

        if (settled !== undefined) return settled

        const cancelled = { ...order, status: "cancelled" as const }
        orders.set(order.id, cancelled)

        return CancellationMutation.Cancelled({ order: cancelled })
      }),
  )

  const getConfirmedOrderTotal = Effect.fn("SalesStore.memory.getConfirmedOrderTotal")(
    (input: GetConfirmedOrderTotalCommand) =>
      Effect.sync(() => {
        const order = orders.get(input.orderId)

        if (order?.tenantId !== input.tenantId) return ConfirmedTotalLookup.NotFound()

        return ConfirmedTotalLookup.Found({
          total: order.total,
          status: order.status,
          confirmedAt: order.confirmedAt,
          legalEntityId: null,
        })
      }),
  )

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
  }
}
