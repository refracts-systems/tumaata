import * as Schema from "effect/Schema"

import { FinancialMajorAmount } from "../../../../framework/foundation/mod.ts"
import { defineEventCatalogEntry } from "../../../../framework/modules/module/mod.ts"
import { SalesCapabilities } from "./capabilities.ts"

const Uuid = Schema.String.check(Schema.isUUID())
const Money = FinancialMajorAmount

export const SalesOrderConfirmedEventPayload = Schema.Struct({
  orderId: Uuid,
  total: Money,
})

export const SalesOrderConfirmedEvent = defineEventCatalogEntry({
  kind: "DomainEvent",
  id: "sales.order.confirmed",
  version: 1,
  owningDomain: "sales",
  title: "Sales order confirmed",
  description: "A sales order was confirmed with its Sales-owned total.",
  stability: "PUBLIC",
  compatibilityRange: { minimumVersion: 1, maximumVersion: 1 },
  payloadSchema: SalesOrderConfirmedEventPayload,
  scope: ["tenant"],
  aggregateType: "sales_order",
  correlationFields: ["orderId"],
  filterableFields: ["orderId"],
  occurredAtSemantics: "owner_commit_time",
  deliveryExpectation: "at_least_once",
  sensitivity: "business_internal_minimized",
  toApplications: { object: "sales.order", read: SalesCapabilities.orderRead },
})

export const SalesDeliveryShippedEventPayload = Schema.Struct({
  deliveryId: Uuid,
  warehouseId: Uuid,
  orderIds: Schema.Array(Uuid),
})

export const SalesDeliveryShippedEvent = defineEventCatalogEntry({
  kind: "DomainEvent",
  id: "sales.delivery.shipped",
  version: 1,
  owningDomain: "sales",
  title: "Delivery shipped",
  description: "Goods of one or several orders of a customer left a warehouse together.",
  stability: "PUBLIC",
  compatibilityRange: { minimumVersion: 1, maximumVersion: 1 },
  payloadSchema: SalesDeliveryShippedEventPayload,
  scope: ["tenant", "legal_entity"],
  aggregateType: "sales.delivery",
  correlationFields: ["deliveryId"],
  filterableFields: ["deliveryId", "warehouseId"],
  occurredAtSemantics: "owner_commit_time",
  deliveryExpectation: "at_least_once",
  sensitivity: "business_internal_minimized",
  toApplications: { object: "sales.delivery", read: SalesCapabilities.orderRead },
})
