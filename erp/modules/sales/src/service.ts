import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  FinancialMajorAmount,
  hashDraftWrite,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  type AuthorizationDenied,
  reachingCommand,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { MessagingService } from "../../../../framework/modules/messaging/mod.ts"
import { NumberingService } from "../../../../framework/modules/numbering/mod.ts"
import { SalesCapabilities } from "./capabilities.ts"
import { committedAmount, CreditExposure, exceedsCreditLimit } from "./credit.ts"
import {
  CreditLimitExceeded,
  CustomerLegalEntityRequired,
  SalesOrderApprovalRequired,
  SalesOrderLegalEntityMismatch,
} from "./errors.ts"
import {
  CancelConfirmedOrderInput,
  ConfirmOrderInput,
  CreateCustomerInput,
  CreateOrderInput,
  CreateQuotationInput,
  GetConfirmedOrderTotalInput,
  type GetCustomerCommand,
  GetCustomerInput,
  GetOrderInput,
  GetQuotationInput,
  ListCustomersInput,
  ListOrdersInput,
  ListQuotationsInput,
  SalesService,
} from "./contract.ts"
import {
  CustomerNotFound,
  QuotationNotFound,
  SalesOrderConfirmationIdempotencyConflict,
  SalesOrderHasDeliveries,
  SalesOrderInvalidState,
  SalesOrderNotFound,
} from "./errors.ts"
import { SalesOrderConfirmedEvent, SalesOrderConfirmedEventPayload } from "./events.ts"
import { OrderApprovalCheck } from "./order-approval.ts"
import type { CreditCheck, NumberOrder, SalesStore } from "./store.ts"
import { CancellationMutation, ConfirmationMutation, ConfirmedTotalLookup } from "./store.ts"

export const makeSalesServiceFromStore = <R>(storeEffect: Effect.Effect<SalesStore, never, R>) =>
  Effect.gen(function* () {
    const store = yield* storeEffect
    const authorization = yield* AuthorizationService
    const reaching = reachingCommand(authorization)
    const messaging = yield* MessagingService
    const exposure = yield* CreditExposure
    const numbering = yield* NumberingService
    const approval = yield* OrderApprovalCheck

    /** Refuses a new document for a customer of an entity out of reach; the document takes theirs. */
    const requireCustomer = Effect.fnUntraced(function* (
      reach: {
        readonly wholeTenant: boolean
        readonly require: (legalEntityId: string | null) => Effect.Effect<void, AuthorizationDenied>
      },
      customer: GetCustomerCommand,
    ) {
      if (reach.wholeTenant) return

      const stored = yield* store.getCustomer(customer)

      if (stored !== undefined) yield* reach.require(stored.legalEntityId)
    })

    const listCustomers = Effect.fn("SalesService.listCustomers")(function* (
      input: Schema.Codec.Encoded<typeof ListCustomersInput>,
    ) {
      const { decoded, ...filter } = yield* reaching(
        ListCustomersInput,
        SalesCapabilities.customerRead,
      )(input)

      return yield* store.listCustomers(decoded, filter)
    })

    const getCustomer = Effect.fn("SalesService.getCustomer")(function* (
      input: Schema.Codec.Encoded<typeof GetCustomerInput>,
    ) {
      const { decoded, require } = yield* reaching(
        GetCustomerInput,
        SalesCapabilities.customerRead,
      )(input)

      const customer = yield* store.getCustomer(decoded)

      if (customer === undefined) {
        return yield* Effect.fail(
          new CustomerNotFound({ tenantId: decoded.tenantId, customerId: decoded.customerId }),
        )
      }

      yield* require(customer.legalEntityId)

      return customer.record
    })

    const listQuotations = Effect.fn("SalesService.listQuotations")(function* (
      input: Schema.Codec.Encoded<typeof ListQuotationsInput>,
    ) {
      const { decoded, ...filter } = yield* reaching(
        ListQuotationsInput,
        SalesCapabilities.quotationRead,
      )(input)

      return yield* store.listQuotations(decoded, filter)
    })

    const getQuotation = Effect.fn("SalesService.getQuotation")(function* (
      input: Schema.Codec.Encoded<typeof GetQuotationInput>,
    ) {
      const { decoded, require } = yield* reaching(
        GetQuotationInput,
        SalesCapabilities.quotationRead,
      )(input)

      const quotation = yield* store.getQuotation(decoded)

      if (quotation === undefined) {
        return yield* Effect.fail(
          new QuotationNotFound({ tenantId: decoded.tenantId, quotationId: decoded.quotationId }),
        )
      }

      yield* require(quotation.legalEntityId)

      return quotation.record
    })

    const listOrders = Effect.fn("SalesService.listOrders")(function* (
      input: Schema.Codec.Encoded<typeof ListOrdersInput>,
    ) {
      const { decoded, ...filter } = yield* reaching(
        ListOrdersInput,
        SalesCapabilities.orderRead,
      )(input)

      return yield* store.listOrders(decoded, filter)
    })

    const getOrder = Effect.fn("SalesService.getOrder")(function* (
      input: Schema.Codec.Encoded<typeof GetOrderInput>,
    ) {
      const { decoded, require } = yield* reaching(
        GetOrderInput,
        SalesCapabilities.orderRead,
      )(input)

      const order = yield* store.getOrder(decoded)

      if (order === undefined) {
        return yield* Effect.fail(
          new SalesOrderNotFound({ tenantId: decoded.tenantId, orderId: decoded.orderId }),
        )
      }

      yield* require(order.legalEntityId)

      return order.record
    })

    const createCustomer = Effect.fn("SalesService.createCustomer")(function* (
      input: Schema.Codec.Encoded<typeof CreateCustomerInput>,
    ) {
      // A customer without a Party belongs to no legal entity, so it needs a tenant-wide grant.
      const decoded = yield* scopedCommand(authorization)(
        CreateCustomerInput,
        SalesCapabilities.customerCreate,
      )(input)

      return yield* store.createCustomer(decoded)
    })

    const createQuotation = Effect.fn("SalesService.createQuotation")(function* (
      input: Schema.Codec.Encoded<typeof CreateQuotationInput>,
    ) {
      const { decoded, ...reach } = yield* reaching(
        CreateQuotationInput,
        SalesCapabilities.quotationCreate,
      )(input)

      yield* requireCustomer(reach, decoded)

      return yield* store.createQuotation(decoded)
    })

    const createOrder = Effect.fn("SalesService.createOrder")(function* (
      input: Schema.Codec.Encoded<typeof CreateOrderInput>,
    ) {
      const { decoded, ...reach } = yield* reaching(
        CreateOrderInput,
        SalesCapabilities.orderCreate,
      )(input)

      yield* requireCustomer(reach, decoded)
      const { principal, ...content } = decoded
      const hash = yield* hashDraftWrite(principal.userAccountId, content)
      const order = yield* store.createOrder(decoded, hash)
      yield* Schema.decodeUnknownEffect(FinancialMajorAmount)(order.total)

      return order
    })

    /** Refuses a draft whose policy asks for an approval that it does not have (`SAL-ORDER-4`). */
    const requireApproval = Effect.fnUntraced(function* (
      order: Parameters<typeof approval.missing>[0],
    ) {
      const status = yield* approval.missing(order)

      if (status !== null) {
        const { tenantId, orderId } = order

        return yield* Effect.fail(new SalesOrderApprovalRequired({ tenantId, orderId, status }))
      }
    })

    const confirmOrder = Effect.fn("SalesService.confirmOrder")(function* (
      input: Schema.Codec.Encoded<typeof ConfirmOrderInput>,
    ) {
      const { decoded, require } = yield* reaching(
        ConfirmOrderInput,
        SalesCapabilities.orderConfirm,
      )(input)

      const normalized = {
        ...decoded,
        commandId: decoded.commandId.trim(),
        correlationId: decoded.correlationId.trim(),
        causationId: decoded.causationId?.trim() ?? null,
        idempotencyKey: decoded.idempotencyKey.trim(),
      }

      // A draft order is checked for its approval and against the customer's credit limit while the
      // customer is locked; a retried confirmation of a confirmed order is not. A refusal names the customer's
      // balance, so the order's legal entity is checked first.
      const checkCredit: CreditCheck = (credit) =>
        Effect.gen(function* () {
          yield* require(credit.orderLegalEntityId)

          if (
            decoded.legalEntityId !== undefined &&
            credit.orderLegalEntityId !== null &&
            decoded.legalEntityId !== credit.orderLegalEntityId
          ) {
            return yield* Effect.fail(
              new SalesOrderLegalEntityMismatch({
                tenantId: decoded.tenantId,
                orderId: decoded.orderId,
                legalEntityId: decoded.legalEntityId,
              }),
            )
          }

          if (credit.status !== "draft") return
          yield* requireApproval(decoded)

          if (
            credit.creditLimit === null ||
            credit.partyId === null ||
            credit.legalEntityId === null
          ) {
            return
          }

          const customer = { tenantId: decoded.tenantId, legalEntityId: credit.legalEntityId }

          const receivableBalance = yield* exposure.receivableBalance({
            ...customer,
            partyId: credit.partyId,
          })

          const [orderTotal, ...confirmedTotals] = yield* exposure.inBaseCurrency({
            ...customer,
            amounts: [
              { amount: credit.total, currency: credit.currency },
              ...credit.confirmedOrders.map(({ total, currency }) => ({ amount: total, currency })),
            ],
          })

          const invoiced = yield* exposure.invoicedNet({
            tenantId: decoded.tenantId,
            orderIds: credit.confirmedOrders.map((order) => order.id),
          })

          const confirmedNotInvoiced = committedAmount(confirmedTotals, invoiced)

          if (
            exceedsCreditLimit(
              credit.creditLimit,
              { receivableBalance, confirmedNotInvoiced },
              orderTotal!,
            )
          ) {
            return yield* Effect.fail(
              new CreditLimitExceeded({
                tenantId: decoded.tenantId,
                orderId: decoded.orderId,
                customerId: credit.customerId,
                creditLimit: credit.creditLimit,
                receivableBalance,
                orderTotal: orderTotal!,
              }),
            )
          }
        })

      // The number belongs to the legal entity that issues the order (ADR-0095), so an order whose
      // customer has none cannot be confirmed (`SAL-CUST-2`). The series is locked until the
      // confirmation commits.
      const numberOrder: NumberOrder = (order, legalEntityId, confirmedAt) =>
        legalEntityId === null
          ? Effect.fail(
              new CustomerLegalEntityRequired({
                tenantId: decoded.tenantId,
                customerId: order.customerId,
              }),
            )
          : numbering
              .allocate({
                tenantId: decoded.tenantId,
                scopeId: legalEntityId,
                documentType: "sales.order",
                documentId: order.id,
                documentDate: confirmedAt.toISOString().slice(0, 10),
                prefix: "SO/",
              })
              .pipe(
                Effect.map((allocated) => allocated.number),
                Effect.catchTag("SchemaError", (error) => Effect.die(error)),
              )

      const mutation = yield* store.confirmOrder(
        normalized,
        (order, legalEntityId) =>
          Schema.decodeUnknownEffect(SalesOrderConfirmedEventPayload)({
            orderId: order.id,
            total: order.total,
          }).pipe(
            Effect.flatMap((payload) =>
              messaging.append({
                eventId: uuidv7(),
                eventType: SalesOrderConfirmedEvent.id,
                eventVersion: SalesOrderConfirmedEvent.version,
                tenantId: normalized.tenantId,
                aggregateType: SalesOrderConfirmedEvent.aggregateType,
                aggregateId: order.id,
                commandId: normalized.commandId,
                correlationId: normalized.correlationId,
                causationId: normalized.causationId,
                idempotencyKey: normalized.idempotencyKey,
                actorPrincipalId: normalized.principal.userAccountId,
                occurredAt: order.confirmedAt!,
                payload,
                legalEntityId,
              }),
            ),
          ),
        checkCredit,
        numberOrder,
      )

      return yield* ConfirmationMutation.$match(mutation, {
        Confirmed: ({ order }) => Effect.succeed(order),
        Existing: ({ order }) => Effect.succeed(order),
        NotFound: () =>
          Effect.fail(
            new SalesOrderNotFound({ tenantId: decoded.tenantId, orderId: decoded.orderId }),
          ),
        IdempotencyConflict: () =>
          Effect.fail(
            new SalesOrderConfirmationIdempotencyConflict({
              tenantId: normalized.tenantId,
              orderId: normalized.orderId,
              idempotencyKey: normalized.idempotencyKey,
            }),
          ),
        InvalidState: ({ status }) =>
          Effect.fail(
            new SalesOrderInvalidState({
              tenantId: decoded.tenantId,
              orderId: decoded.orderId,
              status,
            }),
          ),
      })
    })

    const cancelConfirmedOrder = Effect.fn("SalesService.cancelConfirmedOrder")(function* (
      input: Schema.Codec.Encoded<typeof CancelConfirmedOrderInput>,
    ) {
      const { decoded, require } = yield* reaching(
        CancelConfirmedOrderInput,
        SalesCapabilities.orderCancel,
      )(input)

      const result = yield* store.cancelConfirmedOrder(decoded, require)

      return yield* CancellationMutation.$match(result, {
        Cancelled: ({ order }) => Effect.succeed(order),
        HasDeliveries: () =>
          Effect.fail(
            new SalesOrderHasDeliveries({ tenantId: decoded.tenantId, orderId: decoded.orderId }),
          ),
        NotFound: () =>
          Effect.fail(
            new SalesOrderNotFound({ tenantId: decoded.tenantId, orderId: decoded.orderId }),
          ),
        InvalidState: ({ status }) =>
          Effect.fail(
            new SalesOrderInvalidState({
              tenantId: decoded.tenantId,
              orderId: decoded.orderId,
              status,
            }),
          ),
      })
    })

    const getConfirmedOrderTotal = Effect.fn("SalesService.getConfirmedOrderTotal")(function* (
      input: Schema.Codec.Encoded<typeof GetConfirmedOrderTotalInput>,
    ) {
      const { decoded, require } = yield* reaching(
        GetConfirmedOrderTotalInput,
        SalesCapabilities.orderRead,
      )(input)

      const result = yield* store.getConfirmedOrderTotal(decoded)

      if (ConfirmedTotalLookup.$is("Found")(result)) yield* require(result.legalEntityId)

      return yield* ConfirmedTotalLookup.$match(result, {
        NotFound: () =>
          Effect.fail(
            new SalesOrderNotFound({ tenantId: decoded.tenantId, orderId: decoded.orderId }),
          ),
        Found: ({ total, status, confirmedAt }) =>
          status !== "confirmed" || confirmedAt === null
            ? Effect.fail(
                new SalesOrderInvalidState({
                  tenantId: decoded.tenantId,
                  orderId: decoded.orderId,
                  status,
                }),
              )
            : Effect.succeed(total),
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
    } satisfies SalesService
  })
