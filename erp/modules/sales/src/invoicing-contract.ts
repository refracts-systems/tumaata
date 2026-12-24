import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { CalendarDate, type DatabaseFailure, Uuid } from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import type { CustomerNotFound } from "./errors.ts"

const ScopedInput = { principal: Principal, tenantId: Uuid }

const Units = Schema.String.check(Schema.isPattern(/^\d+$/))

/** What an order is invoiced on: what left the warehouse, or what the customer signed for. */
export const InvoiceBasis = Schema.Literals(["delivery", "proof"])

/** Whether a customer gets an invoice for each order, or one for all deliveries of a month. */
export const InvoiceCadence = Schema.Literals(["order", "month"])

/** The basis is copied into an order when it is confirmed; the cadence applies from now on. */
export const InvoicingTerms = Schema.Struct({ basis: InvoiceBasis, cadence: InvoiceCadence })

export type InvoicingTerms = Schema.Schema.Type<typeof InvoicingTerms>

export const SetInvoicingTermsInput = Schema.Struct({
  ...ScopedInput,
  customerId: Uuid,
  ...InvoicingTerms.fields,
})

export const DeliveredWorkInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  /** This customer, whatever its cadence; every customer with one invoice a month when omitted. */
  customerId: Schema.optionalKey(Uuid),
})

/** One delivered order line of one delivery, and how much of it the customer pays for. */
export const DeliveredWork = Schema.Struct({
  customerId: Uuid,
  orderId: Uuid,
  orderNumber: Schema.NullOr(Schema.String),
  orderLineId: Uuid,
  deliveryId: Uuid,
  deliveryNumber: Schema.String,
  /** When it could be invoiced: the delivery or its proof. Null while the proof is missing. */
  chargeableFrom: Schema.NullOr(CalendarDate),
  delivered: Units,
  /** Less what returns took off; never what is already invoiced, which Billing knows. */
  chargeable: Units,
})

export type DeliveredWork = Schema.Schema.Type<typeof DeliveredWork>

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

export interface InvoicingOperations {
  readonly setInvoicingTerms: (
    input: Schema.Codec.Encoded<typeof SetInvoicingTermsInput>,
  ) => Effect.Effect<InvoicingTerms, CustomerNotFound | CommonFailure>
  /** Every delivered line of confirmed orders, the oldest delivery first, for whoever invoices. */
  readonly listDeliveredWork: (
    input: Schema.Codec.Encoded<typeof DeliveredWorkInput>,
  ) => Effect.Effect<ReadonlyArray<DeliveredWork>, CommonFailure>
}
