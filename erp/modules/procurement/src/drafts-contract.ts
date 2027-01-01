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
import type {
  ApprovalLegalEntityMismatch,
  ApprovalRateMissing,
  ApprovalRequest,
} from "../../../../framework/modules/approvals/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import type {
  AccountingLegalEntityNotFound,
  DocumentCurrencyMismatch,
} from "../../accounting/mod.ts"
import type { PartyRelationshipNotFound } from "../../party/mod.ts"
import type { ProductInactive, ProductNotFound } from "../../product/mod.ts"
import type { TaxCodeNotFound } from "../../tax/mod.ts"
import { PurchaseCurrency } from "./contract.ts"
import type { PurchaseOrderQueryInput } from "./documents-contract.ts"
import type * as ProcurementErrors from "./errors.ts"

/** A line as its buyer writes it; a line without a price takes the supplier price. */
export const PurchaseDraftLine = {
  productId: Uuid,
  quantity: PositiveQuantity,
  /** Overrides the supplier price. */
  unitPrice: Schema.optionalKey(FinancialMajorAmount),
  /** Overrides the product's default purchase tax code. */
  taxCodeId: Schema.optionalKey(Schema.NullOr(Uuid)),
  /** What this line is for, beyond the product: a stage of the work, a place, a period. */
  description: Schema.optionalKey(LineDescription),
}

/** A draft order as a form needs it: what may change, and the revision to send back. */
export const PurchaseDraft = Schema.Struct({
  purchaseOrderId: Uuid,
  revision: DraftRevision,
  supplierAccountId: Uuid,
  /** Null on a draft from before orders recorded it. */
  currency: Schema.NullOr(PurchaseCurrency),
  total: FinancialMajorAmount,
  lines: Schema.Array(
    Schema.Struct({
      purchaseOrderLineId: Uuid,
      productId: Uuid,
      quantity: PositiveQuantity,
      unitPrice: FinancialMajorAmount,
      taxCodeId: Schema.NullOr(Uuid),
      description: Schema.NullOr(Schema.String),
    }),
  ),
})

export type PurchaseDraft = Schema.Schema.Type<typeof PurchaseDraft>

/** A changed draft, with the tax estimated at today's rates and the approval it needs now. */
export const ChangedPurchaseDraft = Schema.Struct({
  draft: PurchaseDraft,
  taxTotal: FinancialMajorAmount,
  grandTotal: FinancialMajorAmount,
  /** The approval request when the total exceeds the purchase order approval threshold. */
  approval: Schema.NullOr(Schema.Unknown),
})

export interface ChangedPurchaseDraft {
  readonly draft: PurchaseDraft
  readonly taxTotal: string
  readonly grandTotal: string
  readonly approval: ApprovalRequest | null
}

/** Every line as it will be, in this order; a line that is left out goes. The supplier stays. */
export const ChangePurchaseDraftInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  purchaseOrderId: Uuid,
  /** The revision the caller read; refused when somebody changed the draft since. */
  revision: DraftRevision,
  currency: PurchaseCurrency,
  lines: Schema.Array(
    Schema.Struct({
      ...PurchaseDraftLine,
      /** The line this one replaces, which keeps its days. Without it the line is new. */
      purchaseOrderLineId: Schema.optionalKey(Uuid),
    }),
  )
    .check(Schema.isMinLength(1))
    .check(Schema.isMaxLength(200)),
})

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

export interface PurchaseDraftOperations {
  /** Refused once the order is confirmed. */
  readonly getPurchaseDraft: (
    input: Schema.Codec.Encoded<typeof PurchaseOrderQueryInput>,
  ) => Effect.Effect<
    PurchaseDraft,
    | ProcurementErrors.PurchaseOrderInvalidState
    | ProcurementErrors.PurchaseOrderNotFound
    | CommonFailure
  >
  /** What was approved about the order before stops counting. The same change sent again changes nothing. */
  readonly changePurchaseDraft: (
    input: Schema.Codec.Encoded<typeof ChangePurchaseDraftInput>,
  ) => Effect.Effect<
    ChangedPurchaseDraft,
    | AccountingLegalEntityNotFound
    | ApprovalLegalEntityMismatch
    | ApprovalRateMissing
    | DocumentCurrencyMismatch
    | PartyRelationshipNotFound
    | ProductInactive
    | ProductNotFound
    | TaxCodeNotFound
    | ProcurementErrors.PurchaseDraftChanged
    | ProcurementErrors.PurchaseLineHasDates
    | ProcurementErrors.PurchaseOrderInvalidState
    | ProcurementErrors.PurchaseOrderLineNotFound
    | ProcurementErrors.PurchaseOrderNotFound
    | ProcurementErrors.SupplierAccountNotFound
    | ProcurementErrors.SupplierPriceCurrencyMismatch
    | ProcurementErrors.SupplierPriceNotFound
    | CommonFailure
  >
}
