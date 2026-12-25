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
  PurchaseDateReasonRequired,
  PurchaseOrderInvalidState,
  PurchaseOrderLineNotFound,
  PurchaseOrderNotFound,
} from "./errors.ts"

const ScopedInput = { principal: Principal, tenantId: Uuid }

/** What we asked for, and what the supplier promised; neither changes the other (ADR-0221). */
export const PurchaseDates = Schema.Struct({
  purchaseOrderId: Uuid,
  lines: Schema.Array(
    Schema.Struct({
      purchaseOrderLineId: Uuid,
      productId: Uuid,
      quantity: Schema.String,
      requestedOn: Schema.NullOr(CalendarDate),
      promisedOn: Schema.NullOr(CalendarDate),
      /** Every day that was asked for or promised, the oldest first. */
      history: Schema.Array(RecordedDay),
    }),
  ),
})

export type PurchaseDates = Schema.Schema.Type<typeof PurchaseDates>

/** Goods expected by a day, with what has not been received. */
export const DueArrival = Schema.Struct({
  purchaseOrderId: Uuid,
  number: Schema.NullOr(Schema.String),
  supplierAccountId: Uuid,
  /** The earliest expected day of its open lines, and who recorded that day. */
  expectedOn: CalendarDate,
  recordedBy: Schema.String,
  lines: Schema.Array(
    Schema.Struct({
      purchaseOrderLineId: Uuid,
      productId: Uuid,
      open: Schema.String,
      expectedOn: CalendarDate,
      /** Whose day it is: the supplier's promise, or ours as long as there is none. */
      kind: DayKind,
    }),
  ),
})

export type DueArrival = Schema.Schema.Type<typeof DueArrival>

export const RecordPurchaseDateInput = Schema.Struct({
  ...ScopedInput,
  purchaseOrderId: Uuid,
  kind: DayKind,
  dueOn: CalendarDate,
  /** Left out: every line of the order. */
  purchaseOrderLineIds: Schema.optionalKey(Schema.Array(Uuid).check(Schema.isMinLength(1))),
  reason: Schema.optionalKey(TrimmedText(500)),
})

export const PurchaseDatesInput = Schema.Struct({ ...ScopedInput, purchaseOrderId: Uuid })

export const DueArrivalsInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  /** Expected on this day or before it. */
  until: CalendarDate,
})

/** How many order lines kept their day, in all and per supplier. */
export const ArrivalPunctuality = Schema.Struct({
  total: PunctualityCounts,
  suppliers: Schema.Array(Schema.Struct({ supplierAccountId: Uuid, ...PunctualityCounts.fields })),
})

export type ArrivalPunctuality = Schema.Schema.Type<typeof ArrivalPunctuality>

/** Lines whose first day fell in this period. */
export const ArrivalPunctualityInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  ...PunctualityPeriod,
}).check(punctualityPeriod())

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

export interface PurchaseDateOperations {
  /** Records the day for the lines that have another one; a changed day needs a reason. Repeatable. */
  readonly recordPurchaseDate: (
    input: Schema.Codec.Encoded<typeof RecordPurchaseDateInput>,
  ) => Effect.Effect<
    PurchaseDates,
    | PurchaseDateReasonRequired
    | PurchaseOrderInvalidState
    | PurchaseOrderLineNotFound
    | PurchaseOrderNotFound
    | CommonFailure
  >
  readonly getPurchaseDates: (
    input: Schema.Codec.Encoded<typeof PurchaseDatesInput>,
  ) => Effect.Effect<PurchaseDates, PurchaseOrderNotFound | CommonFailure>
  /** Confirmed orders with lines expected by a day and not wholly received, the earliest first. */
  readonly listDueArrivals: (
    input: Schema.Codec.Encoded<typeof DueArrivalsInput>,
  ) => Effect.Effect<ReadonlyArray<DueArrival>, CommonFailure>
  /** The days before today only: a day that is not over can still be kept. */
  readonly arrivalPunctuality: (
    input: Schema.Codec.Encoded<typeof ArrivalPunctualityInput>,
  ) => Effect.Effect<ArrivalPunctuality, CommonFailure>
}
