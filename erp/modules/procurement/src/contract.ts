import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  DatabaseFailure,
  FinancialMajorAmount,
  InstantString,
  ReplicaConsistencyFailure,
  requireExactMajorToMinor,
  LineDescription,
} from "../../../../framework/foundation/mod.ts"
import type {
  ApprovalLegalEntityMismatch,
  ApprovalRateMissing,
} from "../../../../framework/modules/approvals/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type {
  AccountingLegalEntityNotFound,
  DocumentCurrencyMismatch,
} from "../../accounting/mod.ts"
import type { PartyRelationshipNotFound } from "../../party/mod.ts"
import type { ProductInactive, ProductNotFound } from "../../product/mod.ts"
import type { TaxCodeNotFound } from "../../tax/mod.ts"
import { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import {
  InventoryService,
  type StockDayClosed,
  type TrackedIdentityRequired,
  UnitOfMeasure,
} from "../../inventory/mod.ts"
import { EventIdempotencyConflict } from "../../../../framework/modules/messaging/mod.ts"
import {
  PurchaseOrderApprovalRequired,
  PurchaseOrderConfirmationIdempotencyConflict,
  PurchaseOrderCurrencyRequired,
  PurchaseOrderHasReceipts,
  PurchaseOrderInvalidState,
  PurchaseOrderNotFound,
  PurchaseReceiptIdempotencyConflict,
  PurchaseReceiptInventoryReferenceNotFound,
  PurchaseReceiptLineDuplicate,
  PurchaseReceiptLineNotFound,
  PurchaseReceiptQuantityExceeded,
  PurchaseReceiptWarehouseLegalEntityMismatch,
  SupplierAccountAlreadyExists,
  SupplierAccountNotFound,
  SupplierRelationshipNotEligible,
} from "./errors.ts"

const Uuid = Schema.String.check(Schema.isUUID())
const NonEmptyString = Schema.String.check(Schema.isPattern(/\S/))

const TrimmedNonEmptyString = Schema.String.check(
  Schema.makeFilter((value) => /\S/.test(value) && value === value.trim(), {
    expected: "a trimmed nonblank string",
  }),
)

const Quantity = Schema.String.check(
  Schema.makeFilter(
    (value) => /^[1-9]\d*$/.test(value) && BigInt(value) <= 9_223_372_036_854_775_807n,
    { expected: "a positive PostgreSQL bigint quantity" },
  ),
)

export const SupplierAccount = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  supplierRelationshipId: Uuid,
  partyId: Uuid,
  legalEntityId: Uuid,
})

export const PurchaseOrderLine = Schema.Struct({
  itemId: Uuid,
  quantity: Quantity,
  unitPrice: FinancialMajorAmount,
  /** What this line is for, beyond the product: a stage of the work, a place, a period. */
  description: Schema.optionalKey(LineDescription),
})

/** A fact that is null until it is recorded; a record without the key decodes as null. */
const recorded = <S extends Schema.Top>(schema: S) =>
  Schema.NullOr(schema).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null)))

export const PurchaseOrderLineSnapshot = Schema.Struct({
  id: Uuid,
  itemId: Uuid,
  quantity: Quantity,
  unitPrice: FinancialMajorAmount,
  /** The place in the order from 1; null on an order confirmed before it was recorded. */
  position: recorded(Schema.Int),
  /** The product's unit when the order was drafted; null as `position` is. */
  unitOfMeasure: recorded(UnitOfMeasure),
  taxCodeId: recorded(Uuid),
  /** What this line is for, beyond the product: a stage of the work, a place, a period. */
  description: recorded(Schema.String),
  /** The estimate Tax gave at confirmation; null before it (ADR-0188). */
  netAmount: recorded(FinancialMajorAmount),
  taxRate: recorded(Schema.String),
  taxAmount: recorded(FinancialMajorAmount),
})

export const PurchaseOrderStatus = Schema.Literals(["draft", "confirmed", "cancelled"])

/** An ISO 4217 code, as an order and a supplier price state what their amounts are in (ADR-0188). */
export const PurchaseCurrency = Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/))

export const PurchaseOrder = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  supplierAccountId: Uuid,
  status: PurchaseOrderStatus,
  /** The ADR-0095 number, allocated at confirmation; a record without the key decodes as null. */
  number: Schema.NullOr(NonEmptyString).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  confirmedAt: Schema.NullOr(InstantString),
  /** Null on an order created before it was recorded; such a key is optional when decoding. */
  currency: Schema.NullOr(PurchaseCurrency).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
  /** Before tax. */
  total: FinancialMajorAmount,
  /** The tax estimated at confirmation; null on a draft and on an order from before (ADR-0188). */
  taxTotal: recorded(FinancialMajorAmount),
  grandTotal: recorded(FinancialMajorAmount),
  /** In the order of their positions. */
  lines: Schema.Array(PurchaseOrderLineSnapshot).check(Schema.isMinLength(1)),
})
  .check(
    Schema.makeFilter((order) => order.status !== "draft" || order.number === null, {
      expected: "a draft purchase order without a number",
    }),
  )
  .check(
    Schema.makeFilter(
      (order) =>
        (order.status === "draft" && order.confirmedAt === null) ||
        (order.status !== "draft" && order.confirmedAt !== null),
      { expected: "purchase order confirmation metadata consistent with status" },
    ),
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
      { expected: "purchase order total must equal its line totals" },
    ),
  )
  .check(
    Schema.makeFilter(
      (order) => new Set(order.lines.map((line) => line.id)).size === order.lines.length,
      { expected: "purchase order line identities must be unique" },
    ),
  )

export type SupplierAccount = Schema.Schema.Type<typeof SupplierAccount>

export type PurchaseOrderLine = Schema.Schema.Type<typeof PurchaseOrderLine>

export type PurchaseOrderLineSnapshot = Schema.Schema.Type<typeof PurchaseOrderLineSnapshot>

export type PurchaseOrderStatus = Schema.Schema.Type<typeof PurchaseOrderStatus>

export type PurchaseOrder = Schema.Schema.Type<typeof PurchaseOrder>

const ListLimit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))

export const CreateSupplierAccountInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  supplierRelationshipId: Uuid,
})

export const ListSupplierAccountsInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  /** The start of the words of the supplier's name. */
  search: Schema.optionalKey(Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(200))),
  /** The account of one supplier in the list of Party, which has suppliers without an account too. */
  relationshipId: Schema.optionalKey(Uuid),
  limit: Schema.optionalKey(ListLimit),
})

export const CreatePurchaseOrderInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  supplierAccountId: Uuid,
  currency: PurchaseCurrency,
  lines: Schema.Array(PurchaseOrderLine).check(Schema.isMinLength(1)),
})

export const ListPurchaseOrdersInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  supplierAccountId: Schema.optionalKey(Uuid),
  status: Schema.optionalKey(PurchaseOrderStatus),
  limit: Schema.optionalKey(ListLimit),
})

export const ConfirmPurchaseOrderInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  purchaseOrderId: Uuid,
  idempotencyKey: NonEmptyString,
})

export const GetPurchaseOrderInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  purchaseOrderId: Uuid,
})

export const CancelPurchaseOrderInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  purchaseOrderId: Uuid,
})

export const PurchaseReceiptLineInput = Schema.Struct({
  purchaseOrderLineId: Uuid,
  quantity: Quantity,
})

export const ListPurchaseReceiptsInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  purchaseOrderId: Uuid,
  limit: Schema.optionalKey(ListLimit),
})

export type ListSupplierAccounts = Schema.Schema.Type<typeof ListSupplierAccountsInput>

export type ListPurchaseOrders = Schema.Schema.Type<typeof ListPurchaseOrdersInput>

export type ListPurchaseReceipts = Schema.Schema.Type<typeof ListPurchaseReceiptsInput>

export const ReceivePurchaseOrderInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  purchaseOrderId: Uuid,
  warehouseId: Uuid,
  idempotencyKey: NonEmptyString,
  lines: Schema.Array(PurchaseReceiptLineInput)
    .check(Schema.isMinLength(1))
    .check(
      Schema.makeFilter(
        (lines) => new Set(lines.map((line) => line.purchaseOrderLineId)).size === lines.length,
        { expected: "purchase receipt lines must reference unique purchase-order lines" },
      ),
    ),
})

export const GoodsReceiptLine = Schema.Struct({
  id: Uuid,
  purchaseOrderLineId: Uuid,
  itemId: Uuid,
  quantity: Quantity,
  unitOfMeasure: UnitOfMeasure,
})

export const GoodsReceipt = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  purchaseOrderId: Uuid,
  warehouseId: Uuid,
  idempotencyKey: TrimmedNonEmptyString,
  receivedAt: InstantString,
  lines: Schema.Array(GoodsReceiptLine).check(Schema.isMinLength(1)),
})
  .check(
    Schema.makeFilter(
      (receipt) =>
        new Set(receipt.lines.map((line) => line.purchaseOrderLineId)).size ===
        receipt.lines.length,
      { expected: "goods receipt lines must reference unique purchase-order lines" },
    ),
  )
  .check(
    Schema.makeFilter(
      (receipt) => new Set(receipt.lines.map((line) => line.id)).size === receipt.lines.length,
      { expected: "goods receipt line identities must be unique" },
    ),
  )

export type PurchaseReceiptLineInput = Schema.Schema.Type<typeof PurchaseReceiptLineInput>

export type ReceivePurchaseOrder = Schema.Schema.Type<typeof ReceivePurchaseOrderInput>

export type GoodsReceiptLine = Schema.Schema.Type<typeof GoodsReceiptLine>

export type GoodsReceipt = Schema.Schema.Type<typeof GoodsReceipt>

export type CommonFailure =
  | AuthorizationDenied
  | DatabaseFailure
  | EventIdempotencyConflict
  | Schema.SchemaError

export interface ProcurementService {
  readonly createSupplierAccount: (
    input: Schema.Codec.Encoded<typeof CreateSupplierAccountInput>,
  ) => Effect.Effect<
    SupplierAccount,
    SupplierAccountAlreadyExists | SupplierRelationshipNotEligible | CommonFailure
  >
  readonly listSupplierAccounts: (
    input: Schema.Codec.Encoded<typeof ListSupplierAccountsInput>,
  ) => Effect.Effect<
    ReadonlyArray<SupplierAccount>,
    SupplierRelationshipNotEligible | CommonFailure
  >
  readonly createPurchaseOrder: (
    input: Schema.Codec.Encoded<typeof CreatePurchaseOrderInput>,
  ) => Effect.Effect<
    PurchaseOrder,
    | SupplierAccountNotFound
    | PartyRelationshipNotFound
    | ProductInactive
    | ProductNotFound
    | TaxCodeNotFound
    | AccountingLegalEntityNotFound
    | DocumentCurrencyMismatch
    | CommonFailure
  >
  readonly getPurchaseOrder: (
    input: Schema.Codec.Encoded<typeof GetPurchaseOrderInput>,
  ) => Effect.Effect<
    PurchaseOrder,
    PurchaseOrderNotFound | ReplicaConsistencyFailure | CommonFailure
  >
  readonly listPurchaseOrders: (
    input: Schema.Codec.Encoded<typeof ListPurchaseOrdersInput>,
  ) => Effect.Effect<ReadonlyArray<PurchaseOrder>, CommonFailure>
  readonly listPurchaseReceipts: (
    input: Schema.Codec.Encoded<typeof ListPurchaseReceiptsInput>,
  ) => Effect.Effect<ReadonlyArray<GoodsReceipt>, CommonFailure>
  readonly confirmPurchaseOrder: (
    input: Schema.Codec.Encoded<typeof ConfirmPurchaseOrderInput>,
  ) => Effect.Effect<
    PurchaseOrder,
    | ApprovalLegalEntityMismatch
    | ApprovalRateMissing
    | PurchaseOrderApprovalRequired
    | PurchaseOrderConfirmationIdempotencyConflict
    | PurchaseOrderCurrencyRequired
    | PurchaseOrderInvalidState
    | PurchaseOrderNotFound
    | ProductNotFound
    | TaxCodeNotFound
    | AccountingLegalEntityNotFound
    | DocumentCurrencyMismatch
    | CommonFailure
  >
  readonly cancelPurchaseOrder: (
    input: Schema.Codec.Encoded<typeof CancelPurchaseOrderInput>,
  ) => Effect.Effect<
    PurchaseOrder,
    PurchaseOrderHasReceipts | PurchaseOrderInvalidState | PurchaseOrderNotFound | CommonFailure
  >
  readonly receivePurchaseOrder: (
    input: Schema.Codec.Encoded<typeof ReceivePurchaseOrderInput>,
  ) => Effect.Effect<
    GoodsReceipt,
    | PurchaseOrderInvalidState
    | PurchaseOrderNotFound
    | PurchaseReceiptIdempotencyConflict
    | PurchaseReceiptLineDuplicate
    | PurchaseReceiptLineNotFound
    | PurchaseReceiptQuantityExceeded
    | PurchaseReceiptInventoryReferenceNotFound
    | PurchaseReceiptWarehouseLegalEntityMismatch
    | SupplierAccountNotFound
    | SupplierRelationshipNotEligible
    | StockDayClosed
    | TrackedIdentityRequired
    | CommonFailure,
    InventoryService
  >
}

export const ProcurementService = Context.Service<ProcurementService>("tumaata/ProcurementService")
