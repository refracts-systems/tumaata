import * as Schema from "effect/Schema"

import { defineEventCatalogEntry } from "../../../../framework/modules/module/mod.ts"
import { BillingCapabilities } from "./capabilities.ts"

const Uuid = Schema.String.check(Schema.isUUID())

export const BillingInvoiceIssuedEventPayload = Schema.Struct({
  invoiceId: Uuid,
  legalEntityId: Uuid,
  partyId: Uuid,
})

export const BillingInvoiceIssuedEvent = defineEventCatalogEntry({
  kind: "DomainEvent",
  id: "billing.invoice.issued",
  version: 1,
  owningDomain: "billing",
  title: "Customer invoice issued",
  description: "A customer invoice was posted by Billing.",
  stability: "PUBLIC",
  compatibilityRange: { minimumVersion: 1, maximumVersion: 1 },
  payloadSchema: BillingInvoiceIssuedEventPayload,
  scope: ["tenant"],
  aggregateType: "customer_invoice",
  correlationFields: ["invoiceId"],
  filterableFields: ["invoiceId"],
  occurredAtSemantics: "owner_commit_time",
  deliveryExpectation: "at_least_once",
  sensitivity: "business_internal_minimized",
  toApplications: { object: "billing.customer_invoice", read: BillingCapabilities.documentRead },
})
