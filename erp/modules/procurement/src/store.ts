import { and, asc, eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  purchaseOrderLines,
  purchaseOrderLineTerms,
  purchaseOrders,
  purchaseReceiptLines,
  purchaseReceipts,
  supplierAccounts,
} from "../../../../db/schema/procurement.ts"
import type { DatabaseService } from "../../../../framework/foundation/mod.ts"
import { statedAmount, type SubjectApproval } from "../../../../framework/modules/approvals/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import {
  AccountingLegalEntityNotFound,
  DocumentCurrencyMismatch,
  type ExchangeRateService,
} from "../../accounting/mod.ts"
import { PartyService } from "../../party/mod.ts"
import type {
  CreateSupplierAccountInput,
  GoodsReceipt,
  GoodsReceiptLine,
  PurchaseOrder,
  PurchaseOrderLineSnapshot,
  PurchaseReceiptLineInput,
} from "./contract.ts"
import { SupplierRelationshipNotEligible } from "./errors.ts"
import { isEligibleSupplierRelationship } from "./supplier-account.ts"

export type ProcurementStore = import("./contract.ts").ProcurementService

type CreateSupplierAccount = Schema.Schema.Type<typeof CreateSupplierAccountInput>

export const loadSupplierRelationship = (party: PartyService, input: CreateSupplierAccount) =>
  party
    .getRelationship({
      principal: input.principal,
      tenantId: input.tenantId,
      relationshipId: input.supplierRelationshipId,
    })
    .pipe(
      Effect.catchTag("PartyRelationshipNotFound", () =>
        Effect.fail(
          new SupplierRelationshipNotEligible({
            tenantId: input.tenantId,
            supplierRelationshipId: input.supplierRelationshipId,
          }),
        ),
      ),
      Effect.flatMap((relationship) =>
        isEligibleSupplierRelationship(relationship)
          ? Effect.succeed(relationship)
          : Effect.fail(
              new SupplierRelationshipNotEligible({
                tenantId: input.tenantId,
                supplierRelationshipId: input.supplierRelationshipId,
              }),
            ),
      ),
    )

/**
 * Refuses a caller who may not read the legal entity stored on a purchase order (ADR-0187 decision 7).
 * An unknown order passes, so that the read itself says what it found.
 */
export const requireOrderEntity = Effect.fnUntraced(function* (
  database: DatabaseService,
  read: {
    readonly wholeTenant: boolean
    readonly require: (legalEntityId: string | null) => Effect.Effect<void, AuthorizationDenied>
  },
  order: { readonly tenantId: string; readonly purchaseOrderId: string },
) {
  if (read.wholeTenant) return

  const [stored] = yield* database.query(
    (db) =>
      db
        .select({ legalEntityId: purchaseOrders.legalEntityId })
        .from(purchaseOrders)
        .where(
          and(
            eq(purchaseOrders.tenantId, order.tenantId),
            eq(purchaseOrders.id, order.purchaseOrderId),
          ),
        ),
    "procurement.purchase_order.legal_entity",
  )

  if (stored !== undefined) yield* read.require(stored.legalEntityId)
})

type WarehouseReach = {
  readonly wholeTenant: boolean
  readonly require: (
    warehouse: { readonly id: string; readonly legalEntityId: string } | undefined,
  ) => Effect.Effect<void, AuthorizationDenied>
}

/** The check of a receipt: the order names the legal entity, and one grant covers both (ADR-0199). */
export const receivingInto = (reach: WarehouseReach, warehouseId: string) => ({
  wholeTenant: reach.wholeTenant,
  require: (legalEntityId: string | null) =>
    reach.require(legalEntityId === null ? undefined : { id: warehouseId, legalEntityId }),
})

export const supplierAccountSelection = {
  id: supplierAccounts.id,
  tenantId: supplierAccounts.tenantId,
  supplierRelationshipId: supplierAccounts.supplierRelationshipId,
}

export const purchaseOrderSelection = {
  id: purchaseOrders.id,
  tenantId: purchaseOrders.tenantId,
  supplierAccountId: purchaseOrders.supplierAccountId,
  status: purchaseOrders.status,
  number: purchaseOrders.number,
  confirmedAt: purchaseOrders.confirmedAt,
  currency: purchaseOrders.currency,
  total: purchaseOrders.total,
  taxTotal: purchaseOrders.taxTotal,
  grandTotal: purchaseOrders.grandTotal,
}

export const purchaseOrderLineSelection = {
  id: purchaseOrderLines.id,
  itemId: purchaseOrderLines.itemId,
  quantity: purchaseOrderLines.quantity,
  unitPrice: purchaseOrderLines.unitPrice,
  position: purchaseOrderLines.position,
  unitOfMeasure: purchaseOrderLines.unitOfMeasure,
  description: purchaseOrderLines.description,
  taxCodeId: purchaseOrderLineTerms.taxCodeId,
  netAmount: purchaseOrderLineTerms.netAmount,
  taxRate: purchaseOrderLineTerms.taxRate,
  taxAmount: purchaseOrderLineTerms.taxAmount,
}

/** Joins the terms of an order line, which an order from before they were recorded lacks. */
export const lineTermsJoin = and(
  eq(purchaseOrderLineTerms.tenantId, purchaseOrderLines.tenantId),
  eq(purchaseOrderLineTerms.purchaseOrderLineId, purchaseOrderLines.id),
)

/** The order of the lines on the document; lines without a position keep the order of their ids. */
export const lineOrder = [asc(purchaseOrderLines.position), asc(purchaseOrderLines.id)]

export const purchaseOrderLineListSelection = {
  purchaseOrderId: purchaseOrderLines.purchaseOrderId,
  ...purchaseOrderLineSelection,
}

export const purchaseReceiptSelection = {
  id: purchaseReceipts.id,
  tenantId: purchaseReceipts.tenantId,
  purchaseOrderId: purchaseReceipts.purchaseOrderId,
  warehouseId: purchaseReceipts.warehouseId,
  idempotencyKey: purchaseReceipts.idempotencyKey,
  receivedAt: purchaseReceipts.receivedAt,
}

export const purchaseReceiptLineSelection = {
  id: purchaseReceiptLines.id,
  purchaseOrderLineId: purchaseReceiptLines.purchaseOrderLineId,
  itemId: purchaseReceiptLines.itemId,
  quantity: purchaseReceiptLines.quantity,
  unitOfMeasure: purchaseReceiptLines.unitOfMeasure,
}

export const purchaseReceiptLineListSelection = {
  receiptId: purchaseReceiptLines.receiptId,
  ...purchaseReceiptLineSelection,
}

export const toGoodsReceipt = (
  row: {
    readonly id: string
    readonly tenantId: string
    readonly purchaseOrderId: string
    readonly warehouseId: string
    readonly idempotencyKey: string
    readonly receivedAt: Date
  },
  lines: ReadonlyArray<GoodsReceiptLine>,
): GoodsReceipt => ({
  id: row.id,
  tenantId: row.tenantId,
  purchaseOrderId: row.purchaseOrderId,
  warehouseId: row.warehouseId,
  idempotencyKey: row.idempotencyKey,
  receivedAt: row.receivedAt.toISOString(),
  lines,
})

export const toGoodsReceiptLine = (row: {
  readonly id: string
  readonly purchaseOrderLineId: string
  readonly itemId: string
  readonly quantity: string
  readonly unitOfMeasure: string
}): GoodsReceiptLine => ({
  id: row.id,
  purchaseOrderLineId: row.purchaseOrderLineId,
  itemId: row.itemId,
  quantity: row.quantity,
  unitOfMeasure: row.unitOfMeasure,
})

export const canonicalReceiptLines = (lines: ReadonlyArray<PurchaseReceiptLineInput>) =>
  [...lines].sort((left, right) =>
    left.purchaseOrderLineId.localeCompare(right.purchaseOrderLineId),
  )

export const sameReceiptLines = (
  left: ReadonlyArray<PurchaseReceiptLineInput>,
  right: ReadonlyArray<GoodsReceiptLine>,
) => {
  const orderedLeft = canonicalReceiptLines(left)

  const orderedRight = [...right].sort((a, b) =>
    a.purchaseOrderLineId.localeCompare(b.purchaseOrderLineId),
  )

  return (
    orderedLeft.length === orderedRight.length &&
    orderedLeft.every((line, index) => {
      const existing = orderedRight[index]!

      return (
        line.purchaseOrderLineId === existing.purchaseOrderLineId &&
        line.quantity === existing.quantity
      )
    })
  )
}

export const toPurchaseOrder = (
  row: {
    readonly id: string
    readonly tenantId: string
    readonly supplierAccountId: string
    readonly status: "draft" | "confirmed" | "cancelled"
    readonly number: string | null
    readonly confirmedAt: Date | null
    readonly currency: string | null
    readonly total: string
    readonly taxTotal: string | null
    readonly grandTotal: string | null
  },
  lines: ReadonlyArray<PurchaseOrderLineSnapshot>,
): PurchaseOrder => ({
  id: row.id,
  tenantId: row.tenantId,
  supplierAccountId: row.supplierAccountId,
  status: row.status,
  number: row.number,
  confirmedAt: row.confirmedAt?.toISOString() ?? null,
  currency: row.currency,
  total: row.total,
  taxTotal: row.taxTotal,
  grandTotal: row.grandTotal,
  lines,
})

export const withProcurementOperationNames = (service: ProcurementStore): ProcurementStore => ({
  createSupplierAccount: Effect.fn("ProcurementService.createSupplierAccount")(
    (input: Parameters<typeof service.createSupplierAccount>[0]) =>
      service.createSupplierAccount(input),
  ),
  listSupplierAccounts: Effect.fn("ProcurementService.listSupplierAccounts")(
    (input: Parameters<typeof service.listSupplierAccounts>[0]) =>
      service.listSupplierAccounts(input),
  ),
  createPurchaseOrder: Effect.fn("ProcurementService.createPurchaseOrder")(
    (input: Parameters<typeof service.createPurchaseOrder>[0]) =>
      service.createPurchaseOrder(input),
  ),
  getPurchaseOrder: Effect.fn("ProcurementService.getPurchaseOrder")(
    (input: Parameters<typeof service.getPurchaseOrder>[0]) => service.getPurchaseOrder(input),
  ),
  listPurchaseOrders: Effect.fn("ProcurementService.listPurchaseOrders")(
    (input: Parameters<typeof service.listPurchaseOrders>[0]) => service.listPurchaseOrders(input),
  ),
  listPurchaseReceipts: Effect.fn("ProcurementService.listPurchaseReceipts")(
    (input: Parameters<typeof service.listPurchaseReceipts>[0]) =>
      service.listPurchaseReceipts(input),
  ),
  confirmPurchaseOrder: Effect.fn("ProcurementService.confirmPurchaseOrder")(
    (input: Parameters<typeof service.confirmPurchaseOrder>[0]) =>
      service.confirmPurchaseOrder(input),
  ),
  cancelPurchaseOrder: Effect.fn("ProcurementService.cancelPurchaseOrder")(
    (input: Parameters<typeof service.cancelPurchaseOrder>[0]) =>
      service.cancelPurchaseOrder(input),
  ),
  receivePurchaseOrder: Effect.fn("ProcurementService.receivePurchaseOrder")(
    (input: Parameters<typeof service.receivePurchaseOrder>[0]) =>
      service.receivePurchaseOrder(input),
  ),
})

/** A request as `decideApprovalCover` reads it: with the amount of the order, not that of a limit (ADR-0302). */
export const grantOf = (request: SubjectApproval | null) =>
  request === null ? null : { status: request.status, amount: statedAmount(request).amount }

/**
 * Fails unless `currency` is the legal entity's base currency (ADR-0188), which Accounting answers
 * to whoever may read a legal entity, so that a purchaser need not be allowed to post journals. A
 * base currency is set once and never changes, so reading it takes no lock.
 */
export const checkBaseCurrency = (
  rates: ExchangeRateService,
  input: {
    readonly principal: CreateSupplierAccount["principal"]
    readonly tenantId: string
    readonly legalEntityId: string
    readonly currency: string
  },
) =>
  Effect.gen(function* () {
    const { principal, tenantId, legalEntityId, currency } = input

    const baseCurrency = (yield* rates.legalEntityCurrencies({
      principal,
      tenantId,
      legalEntityIds: [legalEntityId],
    })).get(legalEntityId)

    if (baseCurrency === undefined) {
      return yield* Effect.fail(new AccountingLegalEntityNotFound({ tenantId, legalEntityId }))
    }

    if (baseCurrency !== currency) {
      return yield* Effect.fail(new DocumentCurrencyMismatch({ currency, baseCurrency }))
    }
  })
