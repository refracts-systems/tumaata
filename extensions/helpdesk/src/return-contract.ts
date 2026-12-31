import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  CustomerReturn,
  RequestReturnInput,
  type SalesDocumentServiceContract,
} from "../../../erp/modules/sales/mod.ts"
import { type DatabaseFailure, InstantString, Uuid } from "../../../framework/foundation/mod.ts"
import { Principal } from "../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../framework/modules/authorization/mod.ts"
import type { TicketInvalidState, TicketNotFound, TicketReturnRefused } from "./errors.ts"

const Scope = { principal: Principal, tenantId: Uuid }

const { deliveryId, requestedOn, reason, lines } = RequestReturnInput.fields

export const OpenCustomerReturnPayload = Schema.Struct({
  /** Repeating the request with the same id opens it once. */
  returnId: Uuid,
  /** The delivery the goods came with. */
  deliveryId,
  requestedOn,
  reason,
  lines,
})

export const OpenCustomerReturnInput = Schema.Struct({
  ...Scope,
  ticketId: Uuid,
  ...OpenCustomerReturnPayload.fields,
})

/** A return that was opened from a ticket. Sales owns it, and its state is read there each time. */
export const TicketReturn = Schema.Struct({
  returnId: Uuid,
  number: Schema.String,
  openedBy: Schema.String,
  openedAt: InstantString,
  /** Null for a caller who may not read sales documents of the legal entity. */
  customerReturn: Schema.NullOr(CustomerReturn),
})

export type TicketReturn = Schema.Schema.Type<typeof TicketReturn>

export const ListCustomerReturnsInput = Schema.Struct({ ...Scope, ticketId: Uuid })

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

type SalesFailure = Effect.Error<ReturnType<SalesDocumentServiceContract["requestReturn"]>>

/** The part of the Helpdesk that opens a customer return for a ticket (ADR-0286). */
export interface TicketReturns {
  /**
   * Asks Sales for the return, as the caller, and keeps which ticket it came from. For the assignee or
   * whoever may resolve the ticket, who also needs the rights of Sales.
   */
  readonly openCustomerReturn: (
    input: Schema.Codec.Encoded<typeof OpenCustomerReturnInput>,
  ) => Effect.Effect<
    TicketReturn,
    TicketInvalidState | TicketNotFound | TicketReturnRefused | SalesFailure | CommonFailure
  >
  /** The returns of a ticket the caller may read, oldest first. */
  readonly listCustomerReturns: (
    input: Schema.Codec.Encoded<typeof ListCustomerReturnsInput>,
  ) => Effect.Effect<ReadonlyArray<TicketReturn>, TicketNotFound | CommonFailure>
}
