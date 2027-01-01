import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  type DatabaseFailure,
  FinancialMajorAmount,
  NonNegativeQuantity,
  PositiveQuantity,
  TrimmedText,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import type {
  ApprovalLegalEntityMismatch,
  ApprovalRateMissing,
  ApprovalSubject,
} from "../../../../framework/modules/approvals/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import type {
  DeliveryNotFound,
  DeliveryNotProven,
  DeliveryProofConflict,
  DeliveryProofInvalid,
  ReturnApprovalRequired,
  ReturnExceedsDelivery,
  ReturnOfOneOrder,
  ReturnIdInUse,
  ReturnInvalidState,
  ReturnNotFound,
  SalesOrderNotFound,
} from "./errors.ts"
import { InvoiceBasis } from "./invoicing-contract.ts"

/** What a return states to its approval policy: the credit it gives, and whether goods stay behind. */
export const ReturnApprovalSubject = {
  subjectType: "sales.customer_return",
  measures: [{ name: "credit_without_goods", kind: "choice", choices: ["yes", "no"] }],
} as const satisfies ApprovalSubject

const ScopedInput = { principal: Principal, tenantId: Uuid }
const Reason = TrimmedText(500)

export const ReturnOrigin = Schema.Literals(["difference", "customer"])
export const ReturnStatus = Schema.Literals(["requested", "accepted", "closed", "cancelled"])
export const ReturnResolution = Schema.Literals(["credit", "replace", "none"])

export const DeliveryProof = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  /** Null when the delivery carried goods of several orders; an order shows it with its own lines. */
  orderId: Schema.NullOr(Uuid),
  deliveryId: Uuid,
  receivedOn: CalendarDate,
  receivedBy: Schema.String,
  evidence: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
  recordedBy: Schema.String,
  lines: Schema.Array(
    Schema.Struct({
      orderLineId: Uuid,
      delivered: PositiveQuantity,
      received: NonNegativeQuantity,
      reason: Schema.NullOr(Schema.String),
    }),
  ),
})

export type DeliveryProof = Schema.Schema.Type<typeof DeliveryProof>

export const CustomerReturn = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  number: Schema.String,
  orderId: Uuid,
  deliveryId: Uuid,
  legalEntityId: Uuid,
  origin: ReturnOrigin,
  status: ReturnStatus,
  requestedOn: CalendarDate,
  acceptedOn: Schema.NullOr(CalendarDate),
  reason: Schema.String,
  /** The credit the return gives at the order's prices, before tax, when all of it is settled. */
  creditAmount: FinancialMajorAmount,
  /** Of the order; null is the base currency of the legal entity. */
  currency: Schema.NullOr(Schema.String),
  lines: Schema.Array(
    Schema.Struct({
      orderLineId: Uuid,
      productId: Uuid,
      quantity: PositiveQuantity,
      goodsBack: Schema.Boolean,
      resolution: ReturnResolution,
      /** What came back; it waits while it is less than the quantity of a line whose goods do. */
      arrived: NonNegativeQuantity,
      /** The units the credit or the replacement applies to now. */
      settled: NonNegativeQuantity,
    }),
  ),
})

export type CustomerReturn = Schema.Schema.Type<typeof CustomerReturn>

export const ReturnReceipt = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  returnId: Uuid,
  deliveryId: Uuid,
  legalEntityId: Uuid,
  warehouseId: Uuid,
  receivedOn: CalendarDate,
  lines: Schema.Array(
    Schema.Struct({
      orderLineId: Uuid,
      productId: Uuid,
      quantity: PositiveQuantity,
      /** Units of this product of the same delivery that had come back before; their cost has too. */
      returnedBefore: NonNegativeQuantity,
    }),
  ),
})

export type ReturnReceipt = Schema.Schema.Type<typeof ReturnReceipt>

/** What the customer received and gave back of each delivered line of an order (SAL-OBL-1). */
export const OrderObligations = Schema.Struct({
  orderId: Uuid,
  invoiceBasis: InvoiceBasis,
  lines: Schema.Array(
    Schema.Struct({
      deliveryId: Uuid,
      orderLineId: Uuid,
      delivered: PositiveQuantity,
      /** Null without a proof of delivery. */
      received: Schema.NullOr(NonNegativeQuantity),
      /** Missing in the proof, and nobody has decided what becomes of it. */
      unresolved: NonNegativeQuantity,
      /** What the customer can still ask to return. */
      returnable: NonNegativeQuantity,
    }),
  ),
  proofs: Schema.Array(DeliveryProof),
  returns: Schema.Array(CustomerReturn),
})

export type OrderObligations = Schema.Schema.Type<typeof OrderObligations>

/** The deliveries and returns of a legal entity on which somebody still has to act. */
export const OpenReturnWork = Schema.Struct({
  differences: Schema.Array(
    Schema.Struct({
      orderId: Uuid,
      deliveryId: Uuid,
      deliveryNumber: Schema.String,
      receivedOn: CalendarDate,
      unresolved: PositiveQuantity,
    }),
  ),
  returns: Schema.Array(
    Schema.Struct({
      returnId: Uuid,
      number: Schema.String,
      orderId: Uuid,
      requestedOn: CalendarDate,
      waitsFor: Schema.Literals(["decision", "goods"]),
    }),
  ),
})

export type OpenReturnWork = Schema.Schema.Type<typeof OpenReturnWork>

/** What a customer received in one delivery, and what they can still ask to return of it. */
export const ReturnableDelivery = Schema.Struct({
  deliveryId: Uuid,
  number: Schema.String,
  deliveryDate: CalendarDate,
  lines: Schema.Array(
    Schema.Struct({
      orderId: Uuid,
      orderLineId: Uuid,
      productId: Uuid,
      delivered: PositiveQuantity,
      returnable: NonNegativeQuantity,
    }),
  ),
})

export type ReturnableDelivery = Schema.Schema.Type<typeof ReturnableDelivery>

const eachLineOnce = Schema.makeFilter(
  (lines: ReadonlyArray<{ readonly orderLineId: string }>) =>
    new Set(lines.map((line) => line.orderLineId)).size === lines.length,
  { expected: "each order line appears once" },
)

export const RecordDeliveryProofInput = Schema.Struct({
  ...ScopedInput,
  proofId: Schema.optionalKey(Uuid),
  deliveryId: Uuid,
  receivedOn: CalendarDate,
  receivedBy: TrimmedText(200),
  evidence: Schema.optionalKey(TrimmedText(500)),
  note: Schema.optionalKey(Reason),
  /** Lines of which less was received than delivered; every other line was received whole. */
  differences: Schema.Array(
    Schema.Struct({ orderLineId: Uuid, received: NonNegativeQuantity, reason: Reason }),
  ).check(eachLineOnce),
})

export const RequestReturnInput = Schema.Struct({
  ...ScopedInput,
  returnId: Schema.optionalKey(Uuid),
  deliveryId: Uuid,
  origin: ReturnOrigin,
  requestedOn: CalendarDate,
  reason: Reason,
  lines: Schema.Array(
    Schema.Struct({
      orderLineId: Uuid,
      quantity: PositiveQuantity,
      goodsBack: Schema.Boolean,
      /** `none` refuses a customer's request, or says that missing units were received after all. */
      resolution: ReturnResolution,
    }).check(
      Schema.makeFilter((line) => line.resolution !== "none" || !line.goodsBack, {
        expected: "goods that come back are credited or replaced",
      }),
    ),
  )
    .check(Schema.isMinLength(1))
    .check(eachLineOnce),
})

export const ReturnCommandInput = Schema.Struct({ ...ScopedInput, returnId: Uuid })

export const AcceptReturnInput = Schema.Struct({
  ...ReturnCommandInput.fields,
  /** The tenant's current date, from the composition root. */
  today: CalendarDate,
})

export const RecordReturnReceiptInput = Schema.Struct({
  ...ReturnCommandInput.fields,
  receiptId: Uuid,
  warehouseId: Uuid,
  receivedOn: CalendarDate,
  lines: Schema.Array(Schema.Struct({ orderLineId: Uuid, quantity: PositiveQuantity }))
    .check(Schema.isMinLength(1))
    .check(eachLineOnce),
})

export const OrderObligationsInput = Schema.Struct({ ...ScopedInput, orderId: Uuid })

export const OpenReturnWorkInput = Schema.Struct({ ...ScopedInput, legalEntityId: Uuid })

export const ReturnableDeliveriesInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  partyId: Uuid,
  /** A part of the delivery number, as the customer reads it from the note. */
  number: Schema.optionalKey(TrimmedText(60)),
})

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

/** Proof of delivery and customer returns, which Sales owns (ADR-0200). */
export interface ReturnOperations {
  /** Records what the customer received of a delivery, once. */
  readonly recordDeliveryProof: (
    input: Schema.Codec.Encoded<typeof RecordDeliveryProofInput>,
  ) => Effect.Effect<
    DeliveryProof,
    DeliveryNotFound | DeliveryProofConflict | DeliveryProofInvalid | CommonFailure
  >
  /**
   * Decides what becomes of missing or returned units. It is accepted at once, unless the policy
   * asks for an approval: then it waits as requested.
   */
  readonly requestReturn: (
    input: Schema.Codec.Encoded<typeof RequestReturnInput>,
  ) => Effect.Effect<
    CustomerReturn,
    | ApprovalLegalEntityMismatch
    | ApprovalRateMissing
    | DeliveryNotFound
    | DeliveryNotProven
    | ReturnExceedsDelivery
    | ReturnOfOneOrder
    | ReturnIdInUse
    | CommonFailure
  >
  /** Accepts a requested return once its approval stands. */
  readonly acceptReturn: (
    input: Schema.Codec.Encoded<typeof AcceptReturnInput>,
  ) => Effect.Effect<
    CustomerReturn,
    | ApprovalLegalEntityMismatch
    | ApprovalRateMissing
    | ReturnApprovalRequired
    | ReturnInvalidState
    | ReturnNotFound
    | CommonFailure
  >
  /** Withdraws a return that was not accepted. */
  readonly cancelReturn: (
    input: Schema.Codec.Encoded<typeof ReturnCommandInput>,
  ) => Effect.Effect<CustomerReturn, ReturnInvalidState | ReturnNotFound | CommonFailure>
  /** Stops waiting for goods that do not come; what arrived stays settled. */
  readonly closeReturn: (
    input: Schema.Codec.Encoded<typeof ReturnCommandInput>,
  ) => Effect.Effect<CustomerReturn, ReturnInvalidState | ReturnNotFound | CommonFailure>
  readonly getReturn: (
    input: Schema.Codec.Encoded<typeof ReturnCommandInput>,
  ) => Effect.Effect<CustomerReturn, ReturnNotFound | CommonFailure>
  /** Records goods that came back. Process receives the stock in the same transaction. */
  readonly recordReturnReceipt: (
    input: Schema.Codec.Encoded<typeof RecordReturnReceiptInput>,
  ) => Effect.Effect<
    ReturnReceipt,
    ReturnExceedsDelivery | ReturnIdInUse | ReturnInvalidState | ReturnNotFound | CommonFailure
  >
  readonly getObligations: (
    input: Schema.Codec.Encoded<typeof OrderObligationsInput>,
  ) => Effect.Effect<OrderObligations, SalesOrderNotFound | CommonFailure>
  readonly listOpenReturnWork: (
    input: Schema.Codec.Encoded<typeof OpenReturnWorkInput>,
  ) => Effect.Effect<OpenReturnWork, CommonFailure>
  /** The twenty newest deliveries to a customer, to choose the one goods came with. */
  readonly listReturnableDeliveries: (
    input: Schema.Codec.Encoded<typeof ReturnableDeliveriesInput>,
  ) => Effect.Effect<ReadonlyArray<ReturnableDelivery>, CommonFailure>
}
