import { sql } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import {
  Database,
  type DatabaseFailure,
  FinancialMajorAmount,
  formatSignedMinor,
  requireExactMajorToMinor,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import type { PartyRelationshipNotFound } from "../../party/mod.ts"
import {
  PurchaseDocumentService,
  PurchaseOrderInvalidState,
  type PurchaseOrderNotFound,
} from "../../procurement/mod.ts"
import {
  AdvanceRequest,
  type CustomerLegalEntityRequired,
  SalesDocumentService,
  SalesOrderInvalidState,
  type SalesOrderNotFound,
} from "../../sales/mod.ts"
import {
  Payment,
  type PaymentApproval,
  type PaymentFailure,
  RecordAdvanceInput,
  RequestAdvanceInput,
  SettlementService,
} from "./contract.ts"
import { AdvanceExceedsOrder } from "./errors.ts"

const Uuid = Schema.String.check(Schema.isUUID())
const { paymentId, paymentDate, amount, cashAccountId, payeeAccountId } = RecordAdvanceInput.fields

export const OrderAdvanceInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  orderId: Uuid,
  paymentId,
  paymentDate,
  amount,
  cashAccountId,
  payeeAccountId,
})

export const RequestOrderAdvanceInput = Schema.Struct({
  ...OrderAdvanceInput.fields,
  paymentId: RequestAdvanceInput.fields.paymentId,
  reason: RequestAdvanceInput.fields.reason,
})

export const OrderAdvancesInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  orderId: Uuid,
})

/** What was paid for an order before its invoices, and what became of it (ADR-0200). */
export const OrderAdvances = Schema.Struct({
  orderId: Uuid,
  /** Always empty for a purchase order: the supplier asks, and tumaata keeps no request. */
  requests: Schema.Array(
    Schema.Struct({
      ...AdvanceRequest.fields,
      /** What of it has come in, the first due first. */
      received: FinancialMajorAmount,
    }),
  ),
  requested: FinancialMajorAmount,
  received: FinancialMajorAmount,
  used: FinancialMajorAmount,
  refunded: FinancialMajorAmount,
  /** What is still held for the order. */
  available: FinancialMajorAmount,
  payments: Schema.Array(Payment),
})

export type OrderAdvances = Schema.Schema.Type<typeof OrderAdvances>

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

type SalesFailure = SalesOrderNotFound | CustomerLegalEntityRequired

type PurchaseFailure = PurchaseOrderNotFound | PartyRelationshipNotFound

type AdvanceFailure =
  | AdvanceExceedsOrder
  | PurchaseFailure
  | PurchaseOrderInvalidState
  | PaymentFailure

/**
 * Advances of orders: the owner of the order says whose it is and whether it stands, and Settlement
 * records the money. Each authorizes its own part.
 */
export interface OrderAdvancesService {
  readonly receiveForSalesOrder: (
    input: Schema.Codec.Encoded<typeof OrderAdvanceInput>,
  ) => Effect.Effect<Payment, SalesFailure | SalesOrderInvalidState | PaymentFailure>
  readonly payForPurchaseOrder: (
    input: Schema.Codec.Encoded<typeof OrderAdvanceInput>,
  ) => Effect.Effect<Payment, AdvanceFailure>
  /** Asks for the approval that the policy wants for an advance to a supplier (ADR-0258). */
  readonly requestForPurchaseOrder: (
    input: Schema.Codec.Encoded<typeof RequestOrderAdvanceInput>,
  ) => Effect.Effect<PaymentApproval, AdvanceFailure>
  readonly ofSalesOrder: (
    input: Schema.Codec.Encoded<typeof OrderAdvancesInput>,
  ) => Effect.Effect<OrderAdvances, SalesFailure | CommonFailure>
  readonly ofPurchaseOrder: (
    input: Schema.Codec.Encoded<typeof OrderAdvancesInput>,
  ) => Effect.Effect<OrderAdvances, PurchaseFailure | CommonFailure>
}

export const OrderAdvancesService = Context.Service<OrderAdvancesService>(
  "tumaata/OrderAdvancesService",
)

const minor = (value: string) => requireExactMajorToMinor(value, 2)

const major = (value: bigint) => formatSignedMinor(value, 2)

/** What was received covers the request that is due first, then the next. */
export const coverRequests = (requests: ReadonlyArray<AdvanceRequest>, received: bigint) => {
  let left = received

  return requests.map((request) => {
    const asked = request.cancelled ? 0n : minor(request.amount)
    const covered = left < asked ? left : asked
    left -= covered

    return { ...request, received: major(covered) }
  })
}

/** Adds up the advances of one order. */
export const summarizeAdvances = (
  orderId: string,
  requests: ReadonlyArray<AdvanceRequest>,
  payments: ReadonlyArray<Payment>,
): OrderAdvances => {
  const standing = payments.filter(({ reversal }) => reversal === undefined)

  const total = (of: (payment: Payment) => bigint) =>
    standing.reduce((sum, payment) => sum + of(payment), 0n)

  const received = total((payment) => minor(payment.amount))
  const refunded = total((payment) => minor(payment.refundedAmount))
  const available = total((payment) => minor(payment.unallocatedAmount))

  return {
    orderId,
    requests: coverRequests(requests, received - refunded),
    requested: major(
      requests.reduce(
        (sum, request) => (request.cancelled ? sum : sum + minor(request.amount)),
        0n,
      ),
    ),
    received: major(received),
    used: major(received - refunded - available),
    refunded: major(refunded),
    available: major(available),
    payments,
  }
}

export const makeOrderAdvancesService = Effect.gen(function* () {
  const database = yield* Database
  const sales = yield* SalesDocumentService
  const purchasing = yield* PurchaseDocumentService
  const settlement = yield* SettlementService

  type Scope = { readonly principal: Principal; readonly tenantId: string }

  const paidFor = (scope: Scope, legalEntityId: string, sourceId: string) =>
    settlement.listPayments({ ...scope, legalEntityId, sourceId, purpose: "advance", limit: 200 })

  const receiveForSalesOrder = Effect.fn("OrderAdvancesService.receiveForSalesOrder")(function* (
    input: Schema.Codec.Encoded<typeof OrderAdvanceInput>,
  ) {
    const { orderId, ...money } = yield* Schema.decodeUnknownEffect(OrderAdvanceInput)(input)
    const { principal, tenantId } = money
    const order = yield* sales.getFulfillment({ principal, tenantId, orderId })

    if (order.status !== "confirmed") {
      return yield* Effect.fail(
        new SalesOrderInvalidState({ tenantId, orderId, status: order.status }),
      )
    }

    return yield* settlement.recordAdvance({
      ...money,
      legalEntityId: order.legalEntityId,
      partyId: order.partyId,
      direction: "incoming",
      source: { type: "sales.order", id: orderId },
    })
  })

  /** Advances of one order are paid one after another, so that they stay within it together. */
  const lockOrder = (tenantId: string, orderId: string) =>
    database.transaction(
      (tx) =>
        tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`settlement.order_advance:${tenantId}:${orderId}`}, 0))`,
        ),
      "settlement.order_advance.lock",
    )

  /** Locks a confirmed order and says how the advance is recorded when it stays within the order. */
  const advanceOf = Effect.fnUntraced(function* ({
    orderId,
    ...money
  }: Schema.Schema.Type<typeof OrderAdvanceInput>) {
    const { principal, tenantId } = money
    const scope = { principal, tenantId }
    yield* lockOrder(tenantId, orderId)
    const order = yield* purchasing.getMatching({ ...scope, purchaseOrderId: orderId })

    if (order.status !== "confirmed") {
      return yield* Effect.fail(
        new PurchaseOrderInvalidState({
          tenantId,
          purchaseOrderId: orderId,
          status: order.status,
        }),
      )
    }

    const paid = yield* paidFor(scope, order.legalEntityId, orderId)

    const others = paid.filter(
      ({ id, reversal }) => id !== money.paymentId && reversal === undefined,
    )

    const standing = others.reduce(
      (sum, payment) => sum + minor(payment.amount) - minor(payment.refundedAmount),
      0n,
    )

    const ordered = minor(order.total)

    if (standing + minor(money.amount) > ordered) {
      return yield* Effect.fail(
        new AdvanceExceedsOrder({
          tenantId,
          orderId,
          available: major(ordered - standing),
          requested: money.amount,
        }),
      )
    }

    return {
      ...money,
      legalEntityId: order.legalEntityId,
      partyId: order.partyId,
      direction: "outgoing" as const,
      source: { type: "procurement.purchase_order", id: orderId },
    }
  })

  const payForPurchaseOrder = Effect.fn("OrderAdvancesService.payForPurchaseOrder")(function* (
    input: Schema.Codec.Encoded<typeof OrderAdvanceInput>,
  ) {
    const asked = yield* Schema.decodeUnknownEffect(OrderAdvanceInput)(input)

    return yield* database.withTransaction(
      advanceOf(asked).pipe(Effect.flatMap(settlement.recordAdvance)),
      "settlement.order_advance.pay",
    )
  })

  const requestForPurchaseOrder = Effect.fn("OrderAdvancesService.requestForPurchaseOrder")(
    function* (input: Schema.Codec.Encoded<typeof RequestOrderAdvanceInput>) {
      const { reason, ...asked } =
        yield* Schema.decodeUnknownEffect(RequestOrderAdvanceInput)(input)

      const { paymentId } = asked

      return yield* database.withTransaction(
        advanceOf(asked).pipe(
          Effect.flatMap((advance) => settlement.requestAdvance({ ...advance, paymentId, reason })),
        ),
        "settlement.order_advance.request",
      )
    },
  )

  const ofSalesOrder = Effect.fn("OrderAdvancesService.ofSalesOrder")(function* (
    input: Schema.Codec.Encoded<typeof OrderAdvancesInput>,
  ) {
    const { orderId, ...scope } = yield* Schema.decodeUnknownEffect(OrderAdvancesInput)(input)
    const { legalEntityId } = yield* sales.getFulfillment({ ...scope, orderId })
    const requests = yield* sales.listAdvanceRequests({ ...scope, orderId })

    return summarizeAdvances(orderId, requests, yield* paidFor(scope, legalEntityId, orderId))
  })

  const ofPurchaseOrder = Effect.fn("OrderAdvancesService.ofPurchaseOrder")(function* (
    input: Schema.Codec.Encoded<typeof OrderAdvancesInput>,
  ) {
    const { orderId, ...scope } = yield* Schema.decodeUnknownEffect(OrderAdvancesInput)(input)

    const { legalEntityId } = yield* purchasing.getMatching({ ...scope, purchaseOrderId: orderId })

    return summarizeAdvances(orderId, [], yield* paidFor(scope, legalEntityId, orderId))
  })

  return {
    receiveForSalesOrder,
    payForPurchaseOrder,
    requestForPurchaseOrder,
    ofSalesOrder,
    ofPurchaseOrder,
  } satisfies OrderAdvancesService
})

export const OrderAdvancesLive = Layer.effect(OrderAdvancesService, makeOrderAdvancesService)
