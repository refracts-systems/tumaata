import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  type DatabaseFailure,
  DraftRevision,
  FinancialMajorAmount,
  LineDescription,
  PositiveQuantity,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import type { ProductInactive } from "../../product/mod.ts"
import { OrderCurrency } from "./contract.ts"
import type {
  ChangeQuotationDraftInput,
  OrderQueryInput,
  QuotationCommandInput,
  QuotationDraft,
} from "./documents-contract.ts"
import type {
  CustomerLegalEntityRequired,
  CustomerNotFound,
  OrderFollowsQuotation,
  OrderLineHasDates,
  OrderLineNotFound,
  ProductPriceNotFound,
  QuotationInvalidState,
  QuotationNotFound,
  SalesDraftChanged,
  SalesOrderInvalidState,
  SalesOrderNotFound,
  SalesPriceCurrencyConflict,
} from "./errors.ts"

const DraftChange = {
  principal: Principal,
  tenantId: Uuid,
  /** The revision the caller read; refused when somebody changed the draft since. */
  revision: DraftRevision,
}

const OrderLine = {
  itemId: Uuid,
  quantity: PositiveQuantity,
  unitPrice: FinancialMajorAmount,
}

/** A draft order as a form needs it: what may change, and the revision to send back. */
export const OrderDraft = Schema.Struct({
  orderId: Uuid,
  revision: DraftRevision,
  customerId: Uuid,
  quotationId: Schema.NullOr(Uuid),
  currency: Schema.NullOr(OrderCurrency),
  total: FinancialMajorAmount,
  lines: Schema.Array(
    Schema.Struct({
      ...OrderLine,
      orderLineId: Uuid,
      description: Schema.NullOr(Schema.String),
    }),
  ),
})

export type OrderDraft = Schema.Schema.Type<typeof OrderDraft>

export const ChangedOrderLines = Schema.Array(
  Schema.Struct({
    ...OrderLine,
    /** The line this one replaces, which keeps its days. Without it the line is new. */
    orderLineId: Schema.optionalKey(Uuid),
    description: Schema.optionalKey(LineDescription),
  }),
)
  .check(Schema.isMinLength(1))
  .check(Schema.isMaxLength(200))

/** Every line as it will be; a line that is left out goes. */
export const ChangeOrderDraftInput = Schema.Struct({
  ...DraftChange,
  orderId: Uuid,
  lines: ChangedOrderLines,
})

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

export interface DraftOperations {
  /** Refused once the order is confirmed. */
  readonly getOrderDraft: (
    input: Schema.Codec.Encoded<typeof OrderQueryInput>,
  ) => Effect.Effect<OrderDraft, SalesOrderNotFound | SalesOrderInvalidState | CommonFailure>
  /** What was approved about the order before stops counting. The same change sent again changes nothing. */
  readonly changeOrderDraft: (
    input: Schema.Codec.Encoded<typeof ChangeOrderDraftInput>,
  ) => Effect.Effect<
    OrderDraft,
    | OrderFollowsQuotation
    | OrderLineHasDates
    | OrderLineNotFound
    | ProductInactive
    | SalesDraftChanged
    | SalesOrderInvalidState
    | SalesOrderNotFound
    | CommonFailure
  >
  readonly getQuotationDraft: (
    input: Schema.Codec.Encoded<typeof QuotationCommandInput>,
  ) => Effect.Effect<QuotationDraft, QuotationNotFound | QuotationInvalidState | CommonFailure>
  readonly changeQuotationDraft: (
    input: Schema.Codec.Encoded<typeof ChangeQuotationDraftInput>,
  ) => Effect.Effect<
    QuotationDraft,
    | CustomerLegalEntityRequired
    | CustomerNotFound
    | ProductInactive
    | ProductPriceNotFound
    | QuotationInvalidState
    | QuotationNotFound
    | SalesDraftChanged
    | SalesPriceCurrencyConflict
    | CommonFailure
  >
}
