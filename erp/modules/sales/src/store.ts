import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import type { AnyColumn, SQL } from "drizzle-orm"

import { DatabaseFailure, requireExactMajorToMinor } from "../../../../framework/foundation/mod.ts"
import type { ApprovalRateMissing } from "../../../../framework/modules/approvals/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import { EventIdempotencyConflict } from "../../../../framework/modules/messaging/mod.ts"
import type { ProductInactive } from "../../product/mod.ts"
import type {
  CancelConfirmedOrderCommand,
  ConfirmOrderCommand,
  CreateCustomerCommand,
  CreateOrderCommand,
  CreateQuotationCommand,
  Customer,
  GetConfirmedOrderTotalCommand,
  GetCustomerCommand,
  GetOrderCommand,
  GetQuotationCommand,
  ListCustomersCommand,
  ListOrdersCommand,
  ListQuotationsCommand,
  Quotation,
  SalesOrder,
  SalesOrderLine,
} from "./contract.ts"
import type { SalesOrderStatus } from "./contract.ts"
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
  SalesOrderConfirmationIdempotencyConflict,
  SalesOrderInvalidState,
  SalesOrderApprovalRequired,
  SalesOrderLegalEntityMismatch,
  SalesDocumentIdInUse,
  SalesOrderNotFound,
} from "./errors.ts"

export type SalesStoreFailure =
  | DatabaseFailure
  | CustomerAlreadyExists
  | CustomerNotFound
  | QuotationCustomerMismatch
  | QuotationNotFound
  | SalesOrderNotFound
  | SalesOrderInvalidState
  | SalesOrderConfirmationIdempotencyConflict

export type ConfirmationMutation = Data.TaggedEnum<{
  Confirmed: { readonly order: SalesOrder }
  Existing: { readonly order: SalesOrder }
  NotFound: {}
  IdempotencyConflict: {}
  InvalidState: { readonly status: SalesOrderStatus }
}>

export const ConfirmationMutation = Data.taggedEnum<ConfirmationMutation>()

export type CancellationMutation = Data.TaggedEnum<{
  Cancelled: { readonly order: SalesOrder }
  /** Goods or work already went to the customer. */
  HasDeliveries: {}
  NotFound: {}
  InvalidState: { readonly status: SalesOrderStatus }
}>

export const CancellationMutation = Data.taggedEnum<CancellationMutation>()

export type ConfirmedTotalLookup = Data.TaggedEnum<{
  Found: {
    readonly total: string
    readonly status: SalesOrderStatus
    readonly confirmedAt: string | null
    readonly legalEntityId: string | null
  }
  NotFound: {}
}>

export const ConfirmedTotalLookup = Data.taggedEnum<ConfirmedTotalLookup>()

export type OrderCreation = Data.TaggedEnum<{
  Created: { readonly order: SalesOrder }
  /** The id names an order already; the caller finds out whether it is this one. */
  IdTaken: {}
  QuotationCustomerMismatch: {}
  PricingCurrencyConflict: { readonly currency: string; readonly expectedCurrency: string }
  PricingCurrencyRequired: {}
}>

export const OrderCreation = Data.taggedEnum<OrderCreation>()

export const toSalesOrder = (
  row: {
    readonly id: string
    readonly tenantId: string
    readonly customerId: string
    readonly quotationId: string | null
    readonly status: "draft" | "confirmed" | "cancelled"
    readonly number: string | null
    readonly confirmedAt: Date | null
    readonly total: string
    readonly currency: string | null
  },
  lines: ReadonlyArray<
    Omit<SalesOrderLine, "description"> & { readonly description?: string | null }
  >,
): SalesOrder => {
  const order = {
    id: row.id,
    tenantId: row.tenantId,
    customerId: row.customerId,
    quotationId: row.quotationId,
    status: row.status,
    number: row.number,
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
    total: row.total,

    lines: lines.map(({ itemId, quantity, unitPrice, description }) => {
      const line = { itemId, quantity, unitPrice }

      return description == null ? line : { ...line, description }
    }),
  }

  return row.currency === null ? order : { ...order, currency: row.currency }
}

/** What confirming an order needs to know about its customer's credit, read under a lock. */
export interface CreditContext {
  readonly status: SalesOrderStatus
  readonly total: string
  /** Null is the base currency of the legal entity. */
  readonly currency: string | null
  readonly customerId: string
  readonly creditLimit: string | null
  readonly partyId: string | null
  /** The customer's, which the credit counts in. */
  readonly legalEntityId: string | null
  /** The one stored on the order, which decides who may confirm it (ADR-0187). */
  readonly orderLegalEntityId: string | null
  /** The customer's confirmed orders, which already commit part of the limit. */
  readonly confirmedOrders: ReadonlyArray<{
    readonly id: string
    readonly total: string
    readonly currency: string | null
  }>
}

/** Refuses a caller whose grant does not reach the legal entity stored on a record (ADR-0187). */
export type MayUseEntity = (
  legalEntityId: string | null,
) => Effect.Effect<void, AuthorizationDenied>

/**
 * Fails when the caller may not confirm the order or confirming would pass the limit; runs while the
 * customer is locked, before anything else is decided about the order.
 */
export type CreditCheck = (
  context: CreditContext,
) => Effect.Effect<
  void,
  | AuthorizationDenied
  | ApprovalRateMissing
  | CreditLimitExceeded
  | CreditRateMissing
  | DatabaseFailure
  | SalesOrderApprovalRequired
  | SalesOrderLegalEntityMismatch
  | Schema.SchemaError
>

/**
 * Allocates the ADR-0095 number of an order being confirmed, in the confirmation transaction. The
 * legal entity is the order's, else its customer's; null when neither has one, and then the
 * confirmation fails with `CustomerLegalEntityRequired` instead of leaving an unnumbered order.
 */
export type NumberOrder = (
  order: SalesOrder,
  legalEntityId: string | null,
  confirmedAt: Date,
) => Effect.Effect<string, CustomerLegalEntityRequired | DatabaseFailure>

/** A record with the legal entity stored on it, which decides who may read it (ADR-0187). */
export interface Owned<A> {
  readonly record: A
  readonly legalEntityId: string | null
}

/** What limits a list to the legal entities its reader may see; a record without one needs them all. */
export interface EntityFilter {
  readonly wholeTenant: boolean
  readonly within: (legalEntityId: AnyColumn) => SQL | undefined
}

export interface SalesStore {
  readonly listCustomers: (
    input: ListCustomersCommand,
    filter: EntityFilter,
  ) => Effect.Effect<ReadonlyArray<Customer>, DatabaseFailure>
  readonly getCustomer: (
    input: GetCustomerCommand,
  ) => Effect.Effect<Owned<Customer> | undefined, DatabaseFailure>
  readonly listQuotations: (
    input: ListQuotationsCommand,
    filter: EntityFilter,
  ) => Effect.Effect<ReadonlyArray<Quotation>, DatabaseFailure>
  readonly getQuotation: (
    input: GetQuotationCommand,
  ) => Effect.Effect<Owned<Quotation> | undefined, DatabaseFailure>
  readonly listOrders: (
    input: ListOrdersCommand,
    filter: EntityFilter,
  ) => Effect.Effect<ReadonlyArray<SalesOrder>, DatabaseFailure>
  readonly getOrder: (
    input: GetOrderCommand,
  ) => Effect.Effect<Owned<SalesOrder> | undefined, DatabaseFailure>
  readonly createCustomer: (
    input: CreateCustomerCommand,
  ) => Effect.Effect<Customer, CustomerAlreadyExists | DatabaseFailure>
  readonly createQuotation: (
    input: CreateQuotationCommand,
  ) => Effect.Effect<Quotation, CustomerNotFound | DatabaseFailure>
  /** `hash` says what is written, so that the same order under its own id is returned. */
  readonly createOrder: (
    input: CreateOrderCommand,
    hash: string,
  ) => Effect.Effect<
    SalesOrder,
    | CustomerNotFound
    | ProductInactive
    | QuotationCustomerMismatch
    | QuotationNotFound
    | SalesDocumentIdInUse
    | SalesPriceCurrencyConflict
    | SalesPriceCurrencyRequired
    | DatabaseFailure
  >
  readonly confirmOrder: (
    input: ConfirmOrderCommand,
    append: (
      order: SalesOrder,
      legalEntityId: string | null,
    ) => Effect.Effect<unknown, EventIdempotencyConflict | DatabaseFailure | Schema.SchemaError>,
    checkCredit: CreditCheck,
    numberOrder: NumberOrder,
  ) => Effect.Effect<
    ConfirmationMutation,
    | AuthorizationDenied
    | ApprovalRateMissing
    | CreditLimitExceeded
    | CreditRateMissing
    | CustomerLegalEntityRequired
    | EventIdempotencyConflict
    | DatabaseFailure
    | Schema.SchemaError
    | SalesOrderApprovalRequired
    | SalesOrderConfirmationIdempotencyConflict
    | SalesOrderLegalEntityMismatch
  >
  readonly cancelConfirmedOrder: (
    input: CancelConfirmedOrderCommand,
    mayChange: MayUseEntity,
  ) => Effect.Effect<CancellationMutation, AuthorizationDenied | DatabaseFailure>
  readonly getConfirmedOrderTotal: (
    input: GetConfirmedOrderTotalCommand,
  ) => Effect.Effect<ConfirmedTotalLookup, DatabaseFailure>
}

export const deriveTotal = (lines: ReadonlyArray<SalesOrderLine>): string => {
  const cents = lines.reduce(
    (total, line) => total + BigInt(line.quantity) * requireExactMajorToMinor(line.unitPrice, 2),
    0n,
  )

  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`
}
