import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  type DatabaseFailure,
  DayKind,
  PunctualityCounts,
  PunctualityPeriod,
  punctualityPeriod,
  RecordedDay,
  TrimmedText,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import type {
  OrderDateReasonRequired,
  OrderLineNotFound,
  SalesOrderInvalidState,
  SalesOrderNotFound,
} from "./errors.ts"

const ScopedInput = { principal: Principal, tenantId: Uuid }

export const OrderDates = Schema.Struct({
  orderId: Uuid,
  lines: Schema.Array(
    Schema.Struct({
      orderLineId: Uuid,
      productId: Uuid,
      quantity: Schema.String,
      requestedOn: Schema.NullOr(CalendarDate),
      promisedOn: Schema.NullOr(CalendarDate),
      /** Every day that was asked for or promised, the oldest first. */
      history: Schema.Array(RecordedDay),
    }),
  ),
})

export type OrderDates = Schema.Schema.Type<typeof OrderDates>

/** Deliveries promised for a day, with what is still to be delivered. */
export const DueDelivery = Schema.Struct({
  orderId: Uuid,
  number: Schema.NullOr(Schema.String),
  customerId: Uuid,
  customerName: Schema.String,
  /** The earliest promised day of its open lines, and who promised that day. */
  promisedOn: CalendarDate,
  promisedBy: Schema.String,
  lines: Schema.Array(
    Schema.Struct({
      orderLineId: Uuid,
      productId: Uuid,
      open: Schema.String,
      promisedOn: CalendarDate,
    }),
  ),
})

export type DueDelivery = Schema.Schema.Type<typeof DueDelivery>

export const RecordOrderDateInput = Schema.Struct({
  ...ScopedInput,
  orderId: Uuid,
  kind: DayKind,
  dueOn: CalendarDate,
  /** Left out: every line of the order. */
  orderLineIds: Schema.optionalKey(Schema.Array(Uuid).check(Schema.isMinLength(1))),
  reason: Schema.optionalKey(TrimmedText(500)),
})

export const OrderDatesInput = Schema.Struct({ ...ScopedInput, orderId: Uuid })

export const DueDeliveriesInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  /** Promised for this day or before it. */
  until: CalendarDate,
})

/** How many order lines kept their day, in all and per customer. */
export const DeliveryPunctuality = Schema.Struct({
  total: PunctualityCounts,
  customers: Schema.Array(
    Schema.Struct({ customerId: Uuid, customerName: Schema.String, ...PunctualityCounts.fields }),
  ),
})

export type DeliveryPunctuality = Schema.Schema.Type<typeof DeliveryPunctuality>

/** Lines whose first day fell in this period. */
export const DeliveryPunctualityInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  ...PunctualityPeriod,
}).check(punctualityPeriod())

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

export interface OrderDateOperations {
  /** Records the day for the lines that have another one; a changed day needs a reason. Repeatable. */
  readonly recordOrderDate: (
    input: Schema.Codec.Encoded<typeof RecordOrderDateInput>,
  ) => Effect.Effect<
    OrderDates,
    | OrderDateReasonRequired
    | OrderLineNotFound
    | SalesOrderInvalidState
    | SalesOrderNotFound
    | CommonFailure
  >
  readonly getOrderDates: (
    input: Schema.Codec.Encoded<typeof OrderDatesInput>,
  ) => Effect.Effect<OrderDates, SalesOrderNotFound | CommonFailure>
  /** Confirmed orders with lines promised by a day and not wholly delivered, the earliest first. */
  readonly listDueDeliveries: (
    input: Schema.Codec.Encoded<typeof DueDeliveriesInput>,
  ) => Effect.Effect<ReadonlyArray<DueDelivery>, CommonFailure>
  /** The days before today only: a day that is not over can still be kept. */
  readonly deliveryPunctuality: (
    input: Schema.Codec.Encoded<typeof DeliveryPunctualityInput>,
  ) => Effect.Effect<DeliveryPunctuality, CommonFailure>
}
