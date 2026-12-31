import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { and, eq } from "drizzle-orm"
import { workflowRuns } from "../../../../db/schema/process.ts"
import {
  CalendarDate,
  Database,
  type DatabaseFailure,
  omitUndefined,
  PositiveQuantity,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import type { PostEntryFailure } from "../../accounting/mod.ts"
import {
  type InventoryReferenceNotFound,
  type LotExpired,
  type LotRetestDue,
  type ReturnedStockNotIssued,
  type StockDayClosed,
  StockIdentity,
  StockKeepingService,
  type StockUnavailable,
  type StockValuationUnavailable,
  type TrackedIdentityInvalid,
  type TrackedIdentityRequired,
  type TrackedIdentityUnavailable,
  ValuedStockMovement,
} from "../../inventory/mod.ts"
import { ProductService, type ProductNotFound } from "../../product/mod.ts"
import {
  type AdvanceOutstanding,
  type CustomerLegalEntityRequired,
  Delivery,
  type DeliveryExceedsOrder,
  type DeliveryIdInUse,
  type DeliveryOrdersOfOneCustomer,
  type OrderLineNotFound,
  OrdersDelivery,
  RecordReturnReceiptInput,
  type ReturnExceedsDelivery,
  type ReturnIdInUse,
  type ReturnInvalidState,
  type ReturnNotFound,
  ReturnReceipt,
  SalesDocumentService,
  type SalesOrderInvalidState,
  type SalesOrderNotFound,
} from "../../sales/mod.ts"
import { ProcessWorkflowTypes } from "./contract.ts"
import { OrderRevenueAlreadyPosted } from "./errors.ts"

const Uuid = Schema.String.check(Schema.isUUID())

const DeliveredLines = Schema.Array(
  Schema.Struct({
    orderLineId: Uuid,
    quantity: Schema.String.check(Schema.isPattern(/^[1-9]\d*$/)),
    /** The lot or serials of a tracked item (ADR-0131). */
    identity: Schema.optionalKey(StockIdentity),
  }),
).check(Schema.isMinLength(1))

export const DeliverOrderInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  /** Client-chosen id that makes a retried delivery return the recorded one. */
  deliveryId: Schema.optionalKey(Uuid),
  orderId: Uuid,
  warehouseId: Uuid,
  deliveryDate: CalendarDate,
  lines: DeliveredLines,
})

/** One delivery note with goods of several orders of one customer (SAL-DLV-3). */
export const DeliverOrdersInput = Schema.Struct({
  principal: DeliverOrderInput.fields.principal,
  tenantId: Uuid,
  deliveryId: Schema.optionalKey(Uuid),
  warehouseId: Uuid,
  deliveryDate: CalendarDate,
  orders: Schema.Array(Schema.Struct({ orderId: Uuid, lines: DeliveredLines })).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(50),
  ),
})

export const OrderDelivery = Schema.Struct({
  delivery: Delivery,
  /** The valued stock issue for stockable products; null when only services were delivered. */
  stock: Schema.NullOr(ValuedStockMovement),
})

export const JointDelivery = Schema.Struct({
  delivery: OrdersDelivery,
  stock: Schema.NullOr(ValuedStockMovement),
})

export type JointDelivery = Schema.Schema.Type<typeof JointDelivery>

export type OrderDelivery = Schema.Schema.Type<typeof OrderDelivery>

export const ReceiveReturnInput = Schema.Struct({
  ...RecordReturnReceiptInput.fields,
  lines: Schema.Array(
    Schema.Struct({
      orderLineId: Uuid,
      quantity: PositiveQuantity,
      /** The lot or serials that came back, of a tracked item (ADR-0131). */
      identity: Schema.optionalKey(StockIdentity),
    }),
  ).check(Schema.isMinLength(1)),
})

export const ReceivedReturn = Schema.Struct({
  receipt: ReturnReceipt,
  /** The valued receipt of stockable products; null when only services came back. */
  stock: Schema.NullOr(ValuedStockMovement),
})

export type ReceivedReturn = Schema.Schema.Type<typeof ReceivedReturn>

type StockFailure =
  | ProductNotFound
  | InventoryReferenceNotFound
  | StockDayClosed
  | StockUnavailable
  | StockValuationUnavailable
  | TrackedIdentityInvalid
  | TrackedIdentityRequired
  | TrackedIdentityUnavailable
  | PostEntryFailure
  | AuthorizationDenied
  | DatabaseFailure
  | Schema.SchemaError

export type DeliverOrderFailure =
  | AdvanceOutstanding
  | SalesOrderNotFound
  | SalesOrderInvalidState
  | CustomerLegalEntityRequired
  | OrderLineNotFound
  | DeliveryExceedsOrder
  | DeliveryIdInUse
  | OrderRevenueAlreadyPosted
  | LotExpired
  | LotRetestDue
  | StockFailure

export type ReceiveReturnFailure =
  | ReturnNotFound
  | ReturnInvalidState
  | ReturnExceedsDelivery
  | ReturnIdInUse
  | ReturnedStockNotIssued
  | StockFailure

/**
 * The Order-to-Cash composite commands (ADR-0101). Delivery records Sales' delivery evidence and
 * Inventory's valued stock issue in one transaction; each owner authorizes its own part.
 */
export interface OrderToCashService {
  readonly deliverOrder: (
    input: Schema.Codec.Encoded<typeof DeliverOrderInput>,
  ) => Effect.Effect<OrderDelivery, DeliverOrderFailure>
  /** Delivers goods of several orders of one customer as one delivery, with one stock issue. */
  readonly deliverOrders: (
    input: Schema.Codec.Encoded<typeof DeliverOrdersInput>,
  ) => Effect.Effect<JointDelivery, DeliveryOrdersOfOneCustomer | DeliverOrderFailure>
  /**
   * Receives goods of an accepted return (ADR-0200): Sales records what came back, and Inventory
   * takes it into inspection at the cost of the delivery, in one transaction.
   */
  readonly receiveReturn: (
    input: Schema.Codec.Encoded<typeof ReceiveReturnInput>,
  ) => Effect.Effect<ReceivedReturn, ReceiveReturnFailure>
}

export const OrderToCashService = Context.Service<OrderToCashService>("tumaata/OrderToCashService")

export const makeOrderToCashService = Effect.gen(function* () {
  const database = yield* Database
  const sales = yield* SalesDocumentService
  const stock = yield* StockKeepingService
  const products = yield* ProductService

  /** The lines Inventory moves, each with the lot or serials the caller named for it. */
  const stockable = Effect.fnUntraced(function* <
    Line extends { readonly orderLineId: string; readonly productId: string },
  >(
    scope: { readonly principal: Principal; readonly tenantId: string },
    lines: ReadonlyArray<Line>,
    given: ReadonlyArray<{
      readonly orderLineId: string
      readonly identity?: Schema.Schema.Type<typeof StockIdentity>
    }>,
  ) {
    const identityByLine = new Map(given.map((line) => [line.orderLineId, line.identity]))

    const moved = yield* Effect.forEach(lines, (line) =>
      products.getProduct({ ...scope, productId: line.productId }).pipe(
        Effect.map((product) =>
          product.type === "stockable"
            ? [
                {
                  line,
                  itemId: line.productId,
                  ...omitUndefined({ identity: identityByLine.get(line.orderLineId) }),
                },
              ]
            : [],
        ),
      ),
    )

    return moved.flat()
  })

  const requireRevenueByInvoice = Effect.fnUntraced(function* (tenantId: string, orderId: string) {
    const confirmations = yield* database.query(
      (db) =>
        db
          .select({ id: workflowRuns.id })
          .from(workflowRuns)
          .where(
            and(
              eq(workflowRuns.tenantId, tenantId),
              eq(workflowRuns.workflowType, ProcessWorkflowTypes.confirmation),
              eq(workflowRuns.aggregateId, orderId),
              eq(workflowRuns.status, "succeeded"),
            ),
          )
          .limit(1),
      "process.order_to_cash.revenue_by_confirmation",
    )

    if (confirmations.length > 0) {
      return yield* Effect.fail(new OrderRevenueAlreadyPosted({ tenantId, orderId }))
    }
  })

  const receiveReturn = Effect.fn("OrderToCashService.receiveReturn")(function* (
    input: Schema.Codec.Encoded<typeof ReceiveReturnInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ReceiveReturnInput)(input)
    const { principal, tenantId, lines, ...asked } = decoded
    const scope = { principal, tenantId }

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const receipt = yield* sales.recordReturnReceipt({
          ...scope,
          ...asked,
          lines: lines.map(({ orderLineId, quantity }) => ({ orderLineId, quantity })),
        })

        const stockLines = (yield* stockable(scope, receipt.lines, lines)).map(
          ({ line, ...identified }) => ({
            ...identified,
            quantity: line.quantity,
            returnedBefore: line.returnedBefore,
          }),
        )

        const received =
          stockLines.length === 0
            ? null
            : yield* stock.receiveReturned({
                ...scope,
                warehouseId: receipt.warehouseId,
                postingDate: receipt.receivedOn,
                source: { type: "sales.customer_return_receipt", id: receipt.id },
                issue: { type: "sales.delivery", id: receipt.deliveryId },
                lines: stockLines,
              })

        return { receipt, stock: received }
      }),
      "process.order_to_cash.receive_return",
    )
  })

  /** Sales names what is moved, never the lot or serials, which only Inventory keeps. */
  const unidentified = (lines: Schema.Schema.Type<typeof DeliveredLines>) =>
    lines.map(({ orderLineId, quantity }) => ({ orderLineId, quantity }))

  /** Takes what a recorded delivery carries out of stock, in the transaction that recorded it. */
  const issue = Effect.fnUntraced(function* (
    scope: { readonly principal: Principal; readonly tenantId: string },
    delivery: Pick<OrdersDelivery, "id" | "warehouseId" | "deliveryDate"> & {
      readonly lines: ReadonlyArray<{
        readonly orderLineId: string
        readonly productId: string
        readonly quantity: string
      }>
    },
    orderIds: ReadonlyArray<string>,
    given: Schema.Schema.Type<typeof DeliveredLines>,
  ) {
    // Read after Sales locked the confirmed orders, so a confirmation cannot commit in between.
    for (const orderId of orderIds) yield* requireRevenueByInvoice(scope.tenantId, orderId)

    const lines = (yield* stockable(scope, delivery.lines, given)).map(
      ({ line, ...identified }) => ({ ...identified, quantity: line.quantity }),
    )

    if (lines.length === 0) return null

    // Inventory replays the recorded issue when the delivery is retried.
    return yield* stock.issueValued({
      ...scope,
      warehouseId: delivery.warehouseId,
      postingDate: delivery.deliveryDate,
      // A lot that expired before the delivery date is not delivered (ADR-0140).
      deliveredOn: delivery.deliveryDate,
      source: { type: "sales.delivery", id: delivery.id },
      counterRole: "cost_of_goods_sold",
      lines,
    })
  })

  const deliverOrder = Effect.fn("OrderToCashService.deliverOrder")(function* (
    input: Schema.Codec.Encoded<typeof DeliverOrderInput>,
  ) {
    const { lines, ...decoded } = yield* Schema.decodeUnknownEffect(DeliverOrderInput)(input)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const delivery = yield* sales.recordDelivery({
          ...decoded,
          deliveryId: decoded.deliveryId ?? uuidv7(),
          lines: unidentified(lines),
        })

        const { principal, tenantId, orderId } = decoded

        return {
          delivery,
          stock: yield* issue({ principal, tenantId }, delivery, [orderId], lines),
        }
      }),
      "process.order_to_cash.deliver",
    )
  })

  const deliverOrders = Effect.fn("OrderToCashService.deliverOrders")(function* (
    input: Schema.Codec.Encoded<typeof DeliverOrdersInput>,
  ) {
    const { orders, ...decoded } = yield* Schema.decodeUnknownEffect(DeliverOrdersInput)(input)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const delivery = yield* sales.recordOrdersDelivery({
          ...decoded,
          deliveryId: decoded.deliveryId ?? uuidv7(),
          orders: orders.map(({ orderId, lines }) => ({ orderId, lines: unidentified(lines) })),
        })

        const { principal, tenantId } = decoded
        const given = orders.flatMap(({ lines }) => lines)

        return {
          delivery,
          stock: yield* issue({ principal, tenantId }, delivery, delivery.orderIds, given),
        }
      }),
      "process.order_to_cash.deliver_orders",
    )
  })

  return { deliverOrder, deliverOrders, receiveReturn } satisfies OrderToCashService
})

export const OrderToCashLive = Layer.effect(OrderToCashService, makeOrderToCashService)
