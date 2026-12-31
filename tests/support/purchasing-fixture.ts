import * as Effect from "effect/Effect"

import { GeneralLedgerService, type PostingRole } from "../../erp/modules/accounting/mod.ts"
import { BillingService } from "../../erp/modules/billing/mod.ts"
import { InventoryService } from "../../erp/modules/inventory/mod.ts"
import { PartyService } from "../../erp/modules/party/mod.ts"
import { ProcurementService, PurchaseDocumentService } from "../../erp/modules/procurement/mod.ts"
import { ProductService } from "../../erp/modules/product/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"

type Scope = {
  readonly principal: { readonly userAccountId: string; readonly sessionId: string }
  readonly tenantId: string
}

type OrderedLine = Line & { readonly taxCodeId?: string; readonly productId?: string }

type Line = { readonly quantity: string; readonly unitPrice?: string }

/** Purchase orders, of a service unless a product is named, their receipts, and their bills, without tax. */
export const purchasingFixture = Effect.fnUntraced(function* (scope: Scope, legalEntityId: string) {
  const ledger = yield* GeneralLedgerService
  const party = yield* PartyService
  const products = yield* ProductService
  const inventory = yield* InventoryService
  const procurement = yield* ProcurementService
  const purchasing = yield* PurchaseDocumentService
  const billing = yield* BillingService

  yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })

  const { id: warehouseId } = yield* inventory.createWarehouse({
    ...scope,
    legalEntityId,
    name: "Main",
  })

  const { id: serviceId } = yield* products.createProduct({
    ...scope,
    code: "JASA",
    name: "Jasa",
    type: "service",
  })

  const supplier = Effect.fnUntraced(function* (name: string) {
    const { id: partyId } = yield* party.create({ ...scope, kind: "organization", name })
    yield* party.assignRole({ ...scope, partyId, role: "supplier" })

    const relationship = yield* party.createRelationship({
      ...scope,
      partyId,
      legalEntityId,
      kind: "supplier",
    })

    const account = yield* procurement.createSupplierAccount({
      ...scope,
      supplierRelationshipId: relationship.id,
    })

    return { partyId, accountId: account.id }
  })

  /** A confirmed order of one line. */
  const order = Effect.fnUntraced(function* (
    supplierAccountId: string,
    { quantity, unitPrice = "100.00", taxCodeId, productId = serviceId }: OrderedLine,
  ) {
    const line = { productId, quantity, unitPrice }

    const { purchaseOrderId } = yield* purchasing.draftPurchaseOrder({
      ...scope,
      supplierAccountId,
      currency: "IDR",
      lines: [taxCodeId === undefined ? line : { ...line, taxCodeId }],
    })

    const { lines } = yield* purchasing.releasePurchaseOrder({
      ...scope,
      purchaseOrderId,
      idempotencyKey: `release-${purchaseOrderId}`,
    })

    const { purchaseOrderLineId } = lines[0]!

    const receive = (units: string, receiptDate: string) =>
      purchasing.receiveValued({
        ...scope,
        purchaseOrderId,
        warehouseId,
        receiptDate,
        lines: [{ purchaseOrderLineId, quantity: units }],
      })

    const billOf = (supplierReference: string, line: Line, billDate: string) => ({
      ...scope,
      billId: uuidv7(),
      purchaseOrderId,
      billDate,
      supplierReference,
      lines: [
        { purchaseOrderLineId, quantity: line.quantity, unitPrice: line.unitPrice ?? unitPrice },
      ],
    })

    const bill = (supplierReference: string, line: Line, billDate: string) =>
      billing.billPurchaseOrder(billOf(supplierReference, line, billDate))

    return { purchaseOrderId, purchaseOrderLineId, receive, billOf, bill }
  })

  const balance = (role: PostingRole, asOf: string) =>
    ledger
      .roleBalance({ ...scope, legalEntityId, role, asOf })
      .pipe(Effect.map((result) => result.balance))

  return { supplier, order, balance, warehouseId }
})
