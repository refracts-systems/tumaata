import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  type DatabaseFailure,
  FinancialMajorAmount,
  NonNegativeQuantity,
  PositiveQuantity,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import { AdvanceRequest } from "./advances-contract.ts"
import type { CustomerNotFound } from "./errors.ts"
import { InvoiceBasis } from "./invoicing-contract.ts"
import { OpenReturnWork } from "./returns-contract.ts"

export const CustomerObligationsInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  legalEntityId: Uuid,
  customerId: Uuid,
})

/** What an order line still owes each side, in units; what is invoiced is known to Billing. */
export const LineObligation = Schema.Struct({
  orderLineId: Uuid,
  productId: Uuid,
  unitPrice: FinancialMajorAmount,
  ordered: PositiveQuantity,
  /** Still to be delivered, with what is delivered again. */
  toDeliver: NonNegativeQuantity,
  /** The latest promised day of the line. */
  promisedOn: Schema.NullOr(CalendarDate),
  /** Delivered, and not charged before the customer proves it. */
  toProve: NonNegativeQuantity,
  /** Missing in a proof, and nobody has decided what becomes of it. */
  unresolved: NonNegativeQuantity,
  /** What the customer pays for, whether or not it is invoiced yet. */
  chargeable: NonNegativeQuantity,
})

/** Every confirmed order of a customer in one legal entity, and the returns that wait (SAL-OBL-2). */
export const CustomerObligations = Schema.Struct({
  customerId: Uuid,
  partyId: Schema.NullOr(Uuid),
  orders: Schema.Array(
    Schema.Struct({
      orderId: Uuid,
      number: Schema.NullOr(Schema.String),
      /** Null is the legal entity's own. */
      currency: Schema.NullOr(Schema.String),
      invoiceBasis: InvoiceBasis,
      lines: Schema.Array(LineObligation),
      /** What was asked before the invoice and not withdrawn, the first due first. */
      advanceRequests: Schema.Array(AdvanceRequest),
    }),
  ),
  returns: OpenReturnWork.fields.returns,
})

export type CustomerObligations = Schema.Schema.Type<typeof CustomerObligations>

export interface CustomerObligationOperations {
  readonly listCustomerObligations: (
    input: Schema.Codec.Encoded<typeof CustomerObligationsInput>,
  ) => Effect.Effect<
    CustomerObligations,
    AuthorizationDenied | CustomerNotFound | DatabaseFailure | Schema.SchemaError
  >
}
