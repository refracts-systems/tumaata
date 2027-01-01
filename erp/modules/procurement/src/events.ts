import * as Schema from "effect/Schema"

import { FinancialMajorAmount } from "../../../../framework/foundation/mod.ts"
import { defineEventCatalogEntry } from "../../../../framework/modules/module/mod.ts"
import { ProcurementCapabilities } from "./capabilities.ts"

const Uuid = Schema.String.check(Schema.isUUID())

export const PurchaseOrderConfirmedEventPayloadV1 = Schema.Struct({
  purchaseOrderId: Uuid,
  supplierAccountId: Uuid,
  total: FinancialMajorAmount,
})

export const PurchaseOrderConfirmedEventPayload = Schema.Struct({
  ...PurchaseOrderConfirmedEventPayloadV1.fields,
  currency: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/)),
  /** The estimated tax; `total` is the amount before it. */
  taxTotal: FinancialMajorAmount,
})

const confirmedEvent = {
  kind: "DomainEvent",
  id: "procurement.purchase_order.confirmed",
  owningDomain: "procurement",
  title: "Purchase order confirmed",
  description: "A Procurement-owned purchase order entered its confirmed state.",
  stability: "PUBLIC",
  scope: ["tenant"],
  aggregateType: "procurement.purchase_order",
  correlationFields: ["purchaseOrderId"],
  filterableFields: ["purchaseOrderId", "supplierAccountId"],
  occurredAtSemantics: "owner_commit_time",
  deliveryExpectation: "at_least_once",
  sensitivity: "business_internal_minimized",
} as const

/** No longer published. Events committed before version 2 may still be delivered (ADR-0188). */
export const ProcurementPurchaseOrderConfirmedEventV1 = defineEventCatalogEntry({
  ...confirmedEvent,
  version: 1,
  compatibilityRange: { minimumVersion: 1, maximumVersion: 1 },
  payloadSchema: PurchaseOrderConfirmedEventPayloadV1,
})

export const ProcurementPurchaseOrderConfirmedEvent = defineEventCatalogEntry({
  ...confirmedEvent,
  version: 2,
  compatibilityRange: { minimumVersion: 2, maximumVersion: 2 },
  payloadSchema: PurchaseOrderConfirmedEventPayload,
  toApplications: {
    object: "procurement.purchase_order",
    read: ProcurementCapabilities.purchaseOrderRead,
  },
})
