import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  FinancialMajorAmount,
  requireExactMajorToMinor,
  LineDescription,
} from "../../../../framework/foundation/mod.ts"
import type { ApprovalRateMissing } from "../../../../framework/modules/approvals/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import {
  EventEnvelope,
  EventIdempotencyConflict,
} from "../../../../framework/modules/messaging/mod.ts"
import type { ProductInactive } from "../../product/mod.ts"
import {
  CreditLimitExceeded,
  CreditRateMissing,
  CustomerAlreadyExists,
  CustomerLegalEntityRequired,
  CustomerNotFound,
  QuotationCustomerMismatch,
  QuotationNotFound,
  SalesPriceCurrencyConflict,
  SalesPriceCurrencyRequired,
  SalesOrderApprovalRequired,
  SalesOrderConfirmationIdempotencyConflict,
  SalesOrderHasDeliveries,
  SalesOrderInvalidState,
  SalesOrderLegalEntityMismatch,
  SalesDocumentIdInUse,
  SalesOrderNotFound,
} from "./errors.ts"

const NonEmptyString = Schema.String.check(Schema.isPattern(/\S/))

export const OrderCurrency = Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/))

const TrimmedNonEmptyString = Schema.String.check(
  Schema.makeFilter((value) => /\S/.test(value) && value === value.trim(), {
    expected: "a trimmed nonblank string",
  }),
)

const LowercaseTrimmedNonEmptyString = Schema.String.check(
  Schema.makeFilter(
    (value) => /\S/.test(value) && value === value.trim() && value === value.toLowerCase(),
    { expected: "a trimmed lowercase nonblank string" },
  ),
)

const Uuid = Schema.String.check(Schema.isUUID())
const Money = FinancialMajorAmount

const Quantity = Schema.String.check(
  Schema.makeFilter(
    (value) => /^[1-9]\d*$/.test(value) && BigInt(value) <= 9_223_372_036_854_775_807n,
    { expected: "a positive PostgreSQL bigint quantity" },
  ),
)

const InstantString = EventEnvelope.fields.occurredAt

export const Customer = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  name: TrimmedNonEmptyString,
  email: LowercaseTrimmedNonEmptyString,
})

export const QuotationStatus = Schema.Literals(["draft", "sent", "accepted", "rejected", "expired"])
export const SalesOrderStatus = Schema.Literals(["draft", "confirmed", "cancelled"])

/**
 * The document number (ADR-0095): allocated when a quotation is sent or an order is confirmed, null
 * before that. A record written before numbering has no key and decodes as null, so stored results
 * of the released actions (and Process's stored order confirmations) still decode.
 */
export const DocumentNumber = Schema.NullOr(NonEmptyString).pipe(
  Schema.withDecodingDefaultKey(Effect.succeed(null)),
)

export const Quotation = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  customerId: Uuid,
  status: QuotationStatus,
  number: DocumentNumber,
  total: Money,
}).check(
  Schema.makeFilter((quotation) => quotation.status !== "draft" || quotation.number === null, {
    expected: "a draft quotation without a number",
  }),
)

export const SalesOrderLine = Schema.Struct({
  itemId: Uuid,
  quantity: Quantity,
  unitPrice: Money,
  /** What this line is for, beyond the product: a stage of the work, a place, a period. */
  description: Schema.optionalKey(LineDescription),
})

export const SalesOrder = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  customerId: Uuid,
  quotationId: Schema.NullOr(Uuid),
  status: SalesOrderStatus,
  /** The document number (ADR-0095), allocated at confirmation; null for a draft. */
  number: DocumentNumber,
  confirmedAt: Schema.NullOr(InstantString),
  total: Money,
  currency: Schema.optionalKey(OrderCurrency),
  lines: Schema.Array(SalesOrderLine).check(Schema.isMinLength(1)),
})
  .check(
    Schema.makeFilter(
      (order) =>
        (order.status === "draft" && order.confirmedAt === null) ||
        (order.status !== "draft" && order.confirmedAt !== null),
      { expected: "sales order confirmation metadata consistent with status" },
    ),
  )
  .check(
    Schema.makeFilter((order) => order.status !== "draft" || order.number === null, {
      expected: "a draft sales order without a number",
    }),
  )
  .check(
    Schema.makeFilter(
      (order) => {
        const lineTotal = order.lines.reduce(
          (total, line) =>
            total + requireExactMajorToMinor(line.unitPrice, 2) * BigInt(line.quantity),
          0n,
        )

        return lineTotal === requireExactMajorToMinor(order.total, 2)
      },
      { expected: "sales order total must equal its line totals" },
    ),
  )

export type Customer = Schema.Schema.Type<typeof Customer>

export type QuotationStatus = Schema.Schema.Type<typeof QuotationStatus>

export type Quotation = Schema.Schema.Type<typeof Quotation>

export type SalesOrderStatus = Schema.Schema.Type<typeof SalesOrderStatus>

export type SalesOrderLine = Schema.Schema.Type<typeof SalesOrderLine>

export type SalesOrder = Schema.Schema.Type<typeof SalesOrder>

const ScopedInput = { principal: Principal, tenantId: Uuid }
const ListLimit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))

export const ListCustomersInput = Schema.Struct({
  ...ScopedInput,
  search: Schema.optionalKey(TrimmedNonEmptyString),
  /** Only these customers, for a list narrowed by its custom fields. */
  ids: Schema.optionalKey(Schema.Array(Uuid).check(Schema.isMaxLength(1_000))),
  limit: Schema.optionalKey(ListLimit),
})

export const GetCustomerInput = Schema.Struct({
  ...ScopedInput,
  customerId: Uuid,
})

export const ListQuotationsInput = Schema.Struct({
  ...ScopedInput,
  customerId: Schema.optionalKey(Uuid),
  status: Schema.optionalKey(QuotationStatus),
  limit: Schema.optionalKey(ListLimit),
})

export const GetQuotationInput = Schema.Struct({
  ...ScopedInput,
  quotationId: Uuid,
})

export const ListOrdersInput = Schema.Struct({
  ...ScopedInput,
  customerId: Schema.optionalKey(Uuid),
  /** Only orders created from this quotation. */
  quotationId: Schema.optionalKey(Uuid),
  status: Schema.optionalKey(SalesOrderStatus),
  limit: Schema.optionalKey(ListLimit),
})

export const GetOrderInput = Schema.Struct({
  ...ScopedInput,
  orderId: Uuid,
})

export const CreateCustomerInput = Schema.Struct({
  ...ScopedInput,
  name: NonEmptyString,
  email: NonEmptyString,
})

export const CreateQuotationInput = Schema.Struct({
  ...ScopedInput,
  customerId: Uuid,
  total: Money,
})

export const CreateOrderInput = Schema.Struct({
  ...ScopedInput,
  /** Chosen by the caller, so that sending the same order again returns it (ADR-0293). */
  orderId: Schema.optionalKey(Uuid),
  customerId: Uuid,
  quotationId: Schema.optionalKey(Uuid),
  currency: Schema.optionalKey(OrderCurrency),
  lines: Schema.Array(SalesOrderLine).check(Schema.isMinLength(1)),
})

export const ConfirmOrderInput = Schema.Struct({
  ...ScopedInput,
  orderId: Uuid,
  /** The entity the caller reserves and posts in; refused when the order has another one. */
  legalEntityId: Schema.optionalKey(Uuid),
  commandId: NonEmptyString,
  correlationId: NonEmptyString,
  causationId: Schema.NullOr(NonEmptyString).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
  idempotencyKey: NonEmptyString,
})

export const CancelConfirmedOrderInput = Schema.Struct({ ...ScopedInput, orderId: Uuid })
export const GetConfirmedOrderTotalInput = Schema.Struct({ ...ScopedInput, orderId: Uuid })

export type ListCustomersCommand = Schema.Schema.Type<typeof ListCustomersInput>

export type GetCustomerCommand = Schema.Schema.Type<typeof GetCustomerInput>

export type ListQuotationsCommand = Schema.Schema.Type<typeof ListQuotationsInput>

export type GetQuotationCommand = Schema.Schema.Type<typeof GetQuotationInput>

export type ListOrdersCommand = Schema.Schema.Type<typeof ListOrdersInput>

export type GetOrderCommand = Schema.Schema.Type<typeof GetOrderInput>

export type CreateCustomerCommand = Schema.Schema.Type<typeof CreateCustomerInput>

export type CreateQuotationCommand = Schema.Schema.Type<typeof CreateQuotationInput>

export type CreateOrderCommand = Schema.Schema.Type<typeof CreateOrderInput>

export type ConfirmOrderCommand = Schema.Schema.Type<typeof ConfirmOrderInput>

export type CancelConfirmedOrderCommand = Schema.Schema.Type<typeof CancelConfirmedOrderInput>

export type GetConfirmedOrderTotalCommand = Schema.Schema.Type<typeof GetConfirmedOrderTotalInput>

type CommonFailure =
  | import("../../../../framework/modules/authorization/mod.ts").AuthorizationDenied
  | import("../../../../framework/foundation/mod.ts").DatabaseFailure
  | Schema.SchemaError

export interface SalesService {
  readonly listCustomers: (
    input: Schema.Codec.Encoded<typeof ListCustomersInput>,
  ) => Effect.Effect<ReadonlyArray<Customer>, CommonFailure>
  readonly getCustomer: (
    input: Schema.Codec.Encoded<typeof GetCustomerInput>,
  ) => Effect.Effect<Customer, CustomerNotFound | CommonFailure>
  readonly listQuotations: (
    input: Schema.Codec.Encoded<typeof ListQuotationsInput>,
  ) => Effect.Effect<ReadonlyArray<Quotation>, CommonFailure>
  readonly getQuotation: (
    input: Schema.Codec.Encoded<typeof GetQuotationInput>,
  ) => Effect.Effect<Quotation, QuotationNotFound | CommonFailure>
  readonly listOrders: (
    input: Schema.Codec.Encoded<typeof ListOrdersInput>,
  ) => Effect.Effect<ReadonlyArray<SalesOrder>, CommonFailure>
  readonly getOrder: (
    input: Schema.Codec.Encoded<typeof GetOrderInput>,
  ) => Effect.Effect<SalesOrder, SalesOrderNotFound | CommonFailure>
  readonly createCustomer: (
    input: Schema.Codec.Encoded<typeof CreateCustomerInput>,
  ) => Effect.Effect<Customer, CustomerAlreadyExists | CommonFailure>
  readonly createQuotation: (
    input: Schema.Codec.Encoded<typeof CreateQuotationInput>,
  ) => Effect.Effect<Quotation, CustomerNotFound | CommonFailure>
  readonly createOrder: (
    input: Schema.Codec.Encoded<typeof CreateOrderInput>,
  ) => Effect.Effect<
    SalesOrder,
    | CustomerNotFound
    | ProductInactive
    | QuotationCustomerMismatch
    | QuotationNotFound
    | SalesDocumentIdInUse
    | SalesPriceCurrencyConflict
    | SalesPriceCurrencyRequired
    | CommonFailure
  >
  readonly confirmOrder: (
    input: Schema.Codec.Encoded<typeof ConfirmOrderInput>,
  ) => Effect.Effect<
    SalesOrder,
    | ApprovalRateMissing
    | CreditLimitExceeded
    | CreditRateMissing
    | CustomerLegalEntityRequired
    | EventIdempotencyConflict
    | SalesOrderApprovalRequired
    | SalesOrderConfirmationIdempotencyConflict
    | SalesOrderInvalidState
    | SalesOrderLegalEntityMismatch
    | SalesOrderNotFound
    | CommonFailure
  >
  readonly cancelConfirmedOrder: (
    input: Schema.Codec.Encoded<typeof CancelConfirmedOrderInput>,
  ) => Effect.Effect<
    SalesOrder,
    SalesOrderHasDeliveries | SalesOrderInvalidState | SalesOrderNotFound | CommonFailure
  >
  readonly getConfirmedOrderTotal: (
    input: Schema.Codec.Encoded<typeof GetConfirmedOrderTotalInput>,
  ) => Effect.Effect<string, SalesOrderInvalidState | SalesOrderNotFound | CommonFailure>
}

export {
  CreditLimitExceeded,
  CreditRateMissing,
  CustomerAlreadyExists,
  CustomerLegalEntityRequired,
  CustomerNotFound,
  QuotationCustomerMismatch,
  QuotationNotFound,
  SalesOrderApprovalRequired,
  SalesOrderConfirmationIdempotencyConflict,
  SalesOrderInvalidState,
  SalesOrderLegalEntityMismatch,
  SalesOrderNotFound,
} from "./errors.ts"

export const SalesService = Context.Service<SalesService>("tumaata/SalesService")
