import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  type DatabaseFailure,
  FinancialMajorAmount,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import type {
  AdvanceRequestIdInUse,
  AdvanceRequestNotFound,
  CustomerLegalEntityRequired,
  SalesOrderInvalidState,
  SalesOrderNotFound,
} from "./errors.ts"

const ScopedInput = { principal: Principal, tenantId: Uuid }

/** Asks for part of an order to be paid before its invoice (ADR-0200). It posts nothing. */
export const AdvanceRequest = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  orderId: Uuid,
  /** What the customer transfers, with any tax on it. */
  amount: FinancialMajorAmount,
  dueOn: CalendarDate,
  /** The order is not delivered until the money has come in. */
  holdsDelivery: Schema.Boolean,
  cancelled: Schema.Boolean,
})

export type AdvanceRequest = Schema.Schema.Type<typeof AdvanceRequest>

export const RequestAdvanceInput = Schema.Struct({
  ...ScopedInput,
  /** Client-chosen id that makes a retried command return the recorded request. */
  requestId: Schema.optionalKey(Uuid),
  orderId: Uuid,
  amount: FinancialMajorAmount.check(
    Schema.makeFilter((value) => /[1-9]/.test(value), { expected: "a positive amount" }),
  ),
  dueOn: CalendarDate,
  holdsDelivery: Schema.Boolean,
})

export const CancelAdvanceRequestInput = Schema.Struct({ ...ScopedInput, requestId: Uuid })

export const OrderAdvanceRequestsInput = Schema.Struct({ ...ScopedInput, orderId: Uuid })

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

export interface AdvanceRequestOperations {
  readonly requestAdvance: (
    input: Schema.Codec.Encoded<typeof RequestAdvanceInput>,
  ) => Effect.Effect<
    AdvanceRequest,
    | AdvanceRequestIdInUse
    | CustomerLegalEntityRequired
    | SalesOrderInvalidState
    | SalesOrderNotFound
    | CommonFailure
  >
  /** Stops asking; money that came in stays an advance for the order. Repeatable. */
  readonly cancelAdvanceRequest: (
    input: Schema.Codec.Encoded<typeof CancelAdvanceRequestInput>,
  ) => Effect.Effect<AdvanceRequest, AdvanceRequestNotFound | CommonFailure>
  /** The requests of an order, the first due first. */
  readonly listAdvanceRequests: (
    input: Schema.Codec.Encoded<typeof OrderAdvanceRequestsInput>,
  ) => Effect.Effect<ReadonlyArray<AdvanceRequest>, SalesOrderNotFound | CommonFailure>
}
