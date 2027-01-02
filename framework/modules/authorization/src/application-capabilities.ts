import { CapabilityIds, getCapabilityDefinition } from "./capabilities.ts"
import type { Capability } from "./contract.ts"
import { ExtensionApplicationChanges } from "./extensions.gen.ts"

/** Reading these shows who works here, what they may do, or how the tenant protects itself. */
const closedOwners = new Set([
  "approvals",
  "authorization",
  "features",
  "identity",
  "onboarding",
  "process",
])

/**
 * What an application may change. Each one records what happened outside, or makes something that a person
 * still confirms. None pays, posts, moves stock, or approves. An extension names its own in its manifest.
 */
const changes: ReadonlyArray<Capability> = [
  "application_reports.report.record",
  "party.create",
  "party.party_address.add",
  "party.party_contact.add",
  "product.product.create",
  "product.product.change",
  "sales.customer.create",
  "sales.quotation.create",
  "sales.order.create",
  "sales.order_date.record",
  "sales.delivery_proof.record",
  "procurement.purchase_order.create",
  "procurement.purchase_order_date.record",
  "settlement.bank_statement.import",
  ...ExtensionApplicationChanges,
]

const offered = new Set<Capability>([
  ...changes,
  ...CapabilityIds.filter((capability) => {
    const definition = getCapabilityDefinition(capability)

    return definition?.verb === "read" && !closedOwners.has(definition.owner)
  }),
])

/** Whether an application can be given this at all. What is not listed above is not (ADR-0311). */
export const isOfferedToApplications = (capability: Capability) => offered.has(capability)
