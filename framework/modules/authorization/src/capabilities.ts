import * as Schema from "effect/Schema"

export const CapabilityIds = [
  "authorization.capability.grant",
  "authorization.tenant_membership.add",
  "authorization.tenant_membership.read",
  "authorization.tenant_membership.suspend",
  "authorization.tenant_membership.activate",
  "authorization.tenant_membership.remove",
  "identity.user_account.create",
  "identity.user_account.read",
  "identity.directory.read",
  "identity.user_account.update",
  "identity.membership_manager.set",
  "party.read",
  "party.create",
  "party.legal_entity.create",
  "party.branch.create",
  "party.org_unit.configure",
  "party.party_role.assign",
  "party.party_relationship.create",
  "party.party_relationship.read",
  "party.party_identifier.attach",
  "party.party_representation.create",
  "party.party_representation.activate",
  "party.party_representation.deactivate",
  "sales.customer.create",
  "sales.customer.read",
  "sales.quotation.create",
  "sales.quotation.read",
  "sales.order.create",
  "sales.order.confirm",
  "sales.order.read",
  "sales.order.cancel",
  "procurement.supplier_account.create",
  "procurement.purchase_order.create",
  "procurement.purchase_order.confirm",
  "procurement.purchase_order.read",
  "procurement.purchase_order.cancel",
  "procurement.purchase_receipt.receive",
  "process.order_confirmation.recover",
  "process.order_confirmation.manual_recovery",
  "process.catalog.read",
  "process.definition.validate",
  "process.monitor.read",
  "process.inbox.read",
  "process.history.read",
  "process.runtime.retry",
  "process.runtime.compensate",
  "process.runtime.manual_recovery",
  "inventory.warehouse.read",
  "inventory.warehouse.create",
  "inventory.item.read",
  "inventory.item.create",
  "inventory.stock.read",
  "inventory.stock.receive",
  "inventory.stock.adjust",
  "inventory.stock.reserve",
  "inventory.stock.release",
  "inventory.stock.fulfill",
  "inventory.stock_transfer.create",
  "inventory.stock_transfer.confirm",
  "inventory.stock_transfer.complete",
  "accounting.legal_entity.read",
  "accounting.legal_entity.configure",
  "accounting.financial_engine.activate",
  "accounting.financial_evidence.record",
  "accounting.financial_evidence.read",
  "accounting.financial_reconciliation.checkpoint",
  "accounting.financial_projection.rebuild",
  "accounting.account.read",
  "accounting.account.create",
  "accounting.journal.read",
  "accounting.journal.post",
  "accounting.revenue.read",
  "accounting.revenue.configure",
  "accounting.period.read",
  "accounting.period.open",
  "accounting.period.close",
  "accounting.revenue.post",
  "accounting.revenue.reverse",
  "accounting.chart.apply",
  "accounting.posting_rule.configure",
  "accounting.posting_rule.read",
  "accounting.document_journal.post",
  "accounting.ledger.read",
  "accounting.opening_balance.post",
  "party.party_address.add",
  "party.party_contact.add",
  "party.party_bank_account.add",
  "party.document_preference.configure",
  "product.product.read",
  "product.product.create",
  "inventory.stock.issue",
  "inventory.stock.count",
  "inventory.opening_stock.load",
  "inventory.valuation.read",
  "tax.tax_code.read",
  "tax.tax_code.create",
  "tax.product_tax.configure",
  "tax.tax_rate.schedule",
  "sales.price_list.configure",
  "sales.price_list.read",
  "sales.quotation.send",
  "sales.quotation.decide",
  "sales.delivery.record",
  "sales.credit_limit.configure",
  "sales.customer_group.configure",
  "sales.custom_field.configure",
  "product.custom_field.configure",
  "billing.customer_invoice.create",
  "billing.credit_note.create",
  "billing.supplier_bill.create",
  "billing.document.read",
  "billing.settlement.apply",
  "billing.imported_artifact.import",
  "billing.opening_item.load",
  "billing.print_layout.configure",
  "settlement.payment_term.configure",
  "settlement.payment_term.read",
  "settlement.payment.receive",
  "settlement.payment.make",
  "settlement.report.read",
  "settlement.bank_statement.import",
  "settlement.bank_statement.reconcile",
  "approvals.policy.read",
  "approvals.policy.configure",
  "approvals.request.read",
  "accounting.exchange_rate.configure",
  "accounting.exchange_rate.read",
  "approvals.delegation.revoke",
  "situations.situation.read",
  "situations.situation.assign",
  "situations.situation.detect",
  "situations.flow.own",
  "situations.flow.supervise",
  "situations.calendar.configure",
  "helpdesk.ticket.create",
  "helpdesk.ticket.read",
  "helpdesk.ticket.assign",
  "helpdesk.ticket.resolve",
  "helpdesk.incident.coordinate",
  "localization_id.setup.apply",
  "onboarding.import.stage",
  "onboarding.import.read",
  "onboarding.import.rehearse",
  "onboarding.import.apply",
  "communication.historical_dispatch.record",
  "communication.communication.read",
  "communication.communication.send",
  "procurement.supplier_price.configure",
  "procurement.supplier_price.read",
  "procurement.purchase_return.create",
  "procurement.purchase_order.approve",
  "authorization.role.read",
  "authorization.role.configure",
  "authorization.role.assign",
  "authorization.team.read",
  "authorization.team.create",
  "authorization.team.update",
  "authorization.team_membership.add",
  "authorization.team_membership.remove",
] as const

export const Capability = Schema.Literals(CapabilityIds)

type Capability = Schema.Schema.Type<typeof Capability>

export const LegacyCapabilityIds = [
  "auth.capability.grant",
  "user_account.read",
  "user_account.write",
  "user_account.membership.manage",
  "party.role.assign",
  "party.relationship.create",
  "party.identifier.attach",
  "party.representation.write",
  "inventory.stock.transfer.create",
  "inventory.stock.transfer.confirm",
  "inventory.stock.transfer.complete",
] as const

const forbiddenVerbs = new Set(["manage", "write", "admin", "full_access", "execute"])
const capabilityIdPattern = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,2}$/

export const isCapabilityIdFormat = (value: string): boolean => {
  if (!capabilityIdPattern.test(value)) return false
  const verb = value.slice(value.lastIndexOf(".") + 1)

  return !forbiddenVerbs.has(verb)
}

export const CapabilityId = Schema.String.check(
  Schema.makeFilter((value) => isCapabilityIdFormat(value), {
    expected: "a canonical capability identifier",
  }),
)

const CapabilitySegment = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]*$/))

export const CapabilityOwner = Schema.Literals([
  "authorization",
  "identity",
  "party",
  "sales",
  "procurement",
  "inventory",
  "accounting",
  "process",
  "product",
  "tax",
  "billing",
  "settlement",
  "approvals",
  "localization_id",
  "onboarding",
  "situations",
  "helpdesk",
  "communication",
])

export type CapabilityOwner = Schema.Schema.Type<typeof CapabilityOwner>

export const CapabilityScope = Schema.Literals([
  "tenant",
  "legal_entity",
  "branch",
  "warehouse",
  "department",
  "project",
  "record",
  "hierarchy",
])

export type CapabilityScope = Schema.Schema.Type<typeof CapabilityScope>

export const CapabilityStability = Schema.Literals([
  "PRIVATE",
  "EXPERIMENTAL",
  "PUBLIC",
  "DEPRECATED",
  "RETIRED",
])

export type CapabilityStability = Schema.Schema.Type<typeof CapabilityStability>

export const CapabilityDefinition = Schema.Struct({
  id: CapabilityId,
  owner: CapabilitySegment,
  resource: CapabilitySegment,
  verb: CapabilitySegment,
  version: Schema.Int,
  stability: CapabilityStability,
  scope: Schema.Array(CapabilityScope),
})

export type CapabilityDefinition = Schema.Schema.Type<typeof CapabilityDefinition>

export const CapabilityCatalog = Schema.Array(CapabilityDefinition)

/**
 * Every capability is granted for the tenant. `legal_entity` is added only when the owner's checks of
 * the capability name the legal entity they act in (ADR-0187).
 */
const definition = (
  id: Capability,
  owner: CapabilityOwner,
  resource: string,
  verb: string,
  scope: ReadonlyArray<CapabilityScope> = ["tenant"],
): CapabilityDefinition => ({
  id,
  owner,
  resource,
  verb,
  version: 1,
  stability: "PUBLIC",
  scope,
})

export const CapabilityDefinitions: ReadonlyArray<CapabilityDefinition> = [
  definition("authorization.capability.grant", "authorization", "capability", "grant"),
  definition("authorization.tenant_membership.add", "authorization", "tenant_membership", "add"),
  definition("authorization.tenant_membership.read", "authorization", "tenant_membership", "read"),
  definition(
    "authorization.tenant_membership.suspend",
    "authorization",
    "tenant_membership",
    "suspend",
  ),
  definition(
    "authorization.tenant_membership.activate",
    "authorization",
    "tenant_membership",
    "activate",
  ),
  definition(
    "authorization.tenant_membership.remove",
    "authorization",
    "tenant_membership",
    "remove",
  ),
  definition("identity.user_account.create", "identity", "user_account", "create"),
  definition("identity.user_account.read", "identity", "user_account", "read"),
  definition("identity.directory.read", "identity", "directory", "read"),
  definition("identity.user_account.update", "identity", "user_account", "update"),
  definition("identity.membership_manager.set", "identity", "membership_manager", "set"),
  definition("party.read", "party", "party", "read"),
  definition("party.create", "party", "party", "create"),
  definition("party.legal_entity.create", "party", "legal_entity", "create"),
  definition("party.branch.create", "party", "branch", "create"),
  definition("party.org_unit.configure", "party", "org_unit", "configure"),
  definition("party.party_role.assign", "party", "party_role", "assign"),
  definition("party.party_relationship.create", "party", "party_relationship", "create"),
  definition("party.party_relationship.read", "party", "party_relationship", "read"),
  definition("party.party_identifier.attach", "party", "party_identifier", "attach"),
  definition("party.party_representation.create", "party", "party_representation", "create"),
  definition("party.party_representation.activate", "party", "party_representation", "activate"),
  definition(
    "party.party_representation.deactivate",
    "party",
    "party_representation",
    "deactivate",
  ),
  definition("sales.customer.create", "sales", "customer", "create", ["tenant", "legal_entity"]),
  definition("sales.customer.read", "sales", "customer", "read", ["tenant", "legal_entity"]),
  definition("sales.quotation.create", "sales", "quotation", "create", ["tenant", "legal_entity"]),
  definition("sales.quotation.read", "sales", "quotation", "read", ["tenant", "legal_entity"]),
  definition("sales.order.create", "sales", "order", "create", ["tenant", "legal_entity"]),
  definition("sales.order.confirm", "sales", "order", "confirm", ["tenant", "legal_entity"]),
  definition("sales.order.read", "sales", "order", "read", ["tenant", "legal_entity"]),
  definition("sales.order.cancel", "sales", "order", "cancel", ["tenant", "legal_entity"]),
  definition("procurement.supplier_account.create", "procurement", "supplier_account", "create", [
    "tenant",
    "legal_entity",
  ]),
  definition("procurement.purchase_order.create", "procurement", "purchase_order", "create", [
    "tenant",
    "legal_entity",
  ]),
  definition("procurement.purchase_order.confirm", "procurement", "purchase_order", "confirm", [
    "tenant",
    "legal_entity",
  ]),
  definition("procurement.purchase_order.read", "procurement", "purchase_order", "read", [
    "tenant",
    "legal_entity",
  ]),
  definition("procurement.purchase_order.cancel", "procurement", "purchase_order", "cancel", [
    "tenant",
    "legal_entity",
  ]),
  definition("procurement.purchase_receipt.receive", "procurement", "purchase_receipt", "receive", [
    "tenant",
    "legal_entity",
  ]),
  definition("process.order_confirmation.recover", "process", "order_confirmation", "recover"),
  definition(
    "process.order_confirmation.manual_recovery",
    "process",
    "order_confirmation",
    "manual_recovery",
  ),
  definition("process.catalog.read", "process", "catalog", "read"),
  definition("process.definition.validate", "process", "definition", "validate"),
  definition("process.monitor.read", "process", "monitor", "read"),
  definition("process.inbox.read", "process", "inbox", "read"),
  definition("process.history.read", "process", "history", "read"),
  definition("process.runtime.retry", "process", "runtime", "retry"),
  definition("process.runtime.compensate", "process", "runtime", "compensate"),
  definition("process.runtime.manual_recovery", "process", "runtime", "manual_recovery"),
  definition("inventory.warehouse.read", "inventory", "warehouse", "read", [
    "tenant",
    "legal_entity",
  ]),
  definition("inventory.warehouse.create", "inventory", "warehouse", "create", [
    "tenant",
    "legal_entity",
  ]),
  definition("inventory.item.read", "inventory", "item", "read"),
  definition("inventory.item.create", "inventory", "item", "create"),
  definition("inventory.stock.read", "inventory", "stock", "read", ["tenant", "legal_entity"]),
  definition("inventory.stock.receive", "inventory", "stock", "receive", [
    "tenant",
    "legal_entity",
  ]),
  definition("inventory.stock.adjust", "inventory", "stock", "adjust", ["tenant", "legal_entity"]),
  definition("inventory.stock.reserve", "inventory", "stock", "reserve", [
    "tenant",
    "legal_entity",
  ]),
  definition("inventory.stock.release", "inventory", "stock", "release", [
    "tenant",
    "legal_entity",
  ]),
  definition("inventory.stock.fulfill", "inventory", "stock", "fulfill", [
    "tenant",
    "legal_entity",
  ]),
  definition("inventory.stock_transfer.create", "inventory", "stock_transfer", "create", [
    "tenant",
    "legal_entity",
  ]),
  definition("inventory.stock_transfer.confirm", "inventory", "stock_transfer", "confirm", [
    "tenant",
    "legal_entity",
  ]),
  definition("inventory.stock_transfer.complete", "inventory", "stock_transfer", "complete", [
    "tenant",
    "legal_entity",
  ]),
  definition("accounting.legal_entity.read", "accounting", "legal_entity", "read", [
    "tenant",
    "legal_entity",
  ]),
  definition("accounting.legal_entity.configure", "accounting", "legal_entity", "configure"),
  definition("accounting.financial_engine.activate", "accounting", "financial_engine", "activate"),
  definition("accounting.financial_evidence.record", "accounting", "financial_evidence", "record"),
  definition("accounting.financial_evidence.read", "accounting", "financial_evidence", "read"),
  definition(
    "accounting.financial_reconciliation.checkpoint",
    "accounting",
    "financial_reconciliation",
    "checkpoint",
  ),
  definition(
    "accounting.financial_projection.rebuild",
    "accounting",
    "financial_projection",
    "rebuild",
  ),
  definition("accounting.account.read", "accounting", "account", "read"),
  definition("accounting.account.create", "accounting", "account", "create"),
  definition("accounting.journal.read", "accounting", "journal", "read", [
    "tenant",
    "legal_entity",
  ]),
  definition("accounting.journal.post", "accounting", "journal", "post", [
    "tenant",
    "legal_entity",
  ]),
  definition("accounting.revenue.read", "accounting", "revenue", "read"),
  definition("accounting.revenue.configure", "accounting", "revenue", "configure"),
  definition("accounting.period.read", "accounting", "period", "read", ["tenant", "legal_entity"]),
  definition("accounting.period.open", "accounting", "period", "open", ["tenant", "legal_entity"]),
  definition("accounting.period.close", "accounting", "period", "close", [
    "tenant",
    "legal_entity",
  ]),
  definition("accounting.revenue.post", "accounting", "revenue", "post", [
    "tenant",
    "legal_entity",
  ]),
  definition("accounting.revenue.reverse", "accounting", "revenue", "reverse", [
    "tenant",
    "legal_entity",
  ]),
  definition("accounting.chart.apply", "accounting", "chart", "apply"),
  definition("accounting.posting_rule.configure", "accounting", "posting_rule", "configure", [
    "tenant",
    "legal_entity",
  ]),
  definition("accounting.posting_rule.read", "accounting", "posting_rule", "read", [
    "tenant",
    "legal_entity",
  ]),
  definition("accounting.document_journal.post", "accounting", "document_journal", "post", [
    "tenant",
    "legal_entity",
  ]),
  definition("accounting.ledger.read", "accounting", "ledger", "read", ["tenant", "legal_entity"]),
  definition("accounting.opening_balance.post", "accounting", "opening_balance", "post", [
    "tenant",
    "legal_entity",
  ]),
  definition("party.party_address.add", "party", "party_address", "add"),
  definition("party.party_contact.add", "party", "party_contact", "add"),
  definition("party.party_bank_account.add", "party", "party_bank_account", "add"),
  definition("party.document_preference.configure", "party", "document_preference", "configure"),
  definition("product.product.read", "product", "product", "read"),
  definition("product.product.create", "product", "product", "create"),
  definition("inventory.stock.issue", "inventory", "stock", "issue", ["tenant", "legal_entity"]),
  definition("inventory.stock.count", "inventory", "stock", "count", ["tenant", "legal_entity"]),
  definition("inventory.opening_stock.load", "inventory", "opening_stock", "load", [
    "tenant",
    "legal_entity",
  ]),
  definition("inventory.valuation.read", "inventory", "valuation", "read", [
    "tenant",
    "legal_entity",
  ]),
  definition("tax.tax_code.read", "tax", "tax_code", "read"),
  definition("tax.tax_code.create", "tax", "tax_code", "create"),
  definition("tax.product_tax.configure", "tax", "product_tax", "configure"),
  definition("tax.tax_rate.schedule", "tax", "tax_rate", "schedule"),
  definition("sales.price_list.configure", "sales", "price_list", "configure"),
  definition("sales.price_list.read", "sales", "price_list", "read"),
  definition("sales.quotation.send", "sales", "quotation", "send", ["tenant", "legal_entity"]),
  definition("sales.quotation.decide", "sales", "quotation", "decide", ["tenant", "legal_entity"]),
  definition("sales.delivery.record", "sales", "delivery", "record", ["tenant", "legal_entity"]),
  definition("sales.credit_limit.configure", "sales", "credit_limit", "configure", [
    "tenant",
    "legal_entity",
  ]),
  definition("sales.customer_group.configure", "sales", "customer_group", "configure"),
  definition("sales.custom_field.configure", "sales", "custom_field", "configure"),
  definition("product.custom_field.configure", "product", "custom_field", "configure"),
  definition("billing.customer_invoice.create", "billing", "customer_invoice", "create", [
    "tenant",
    "legal_entity",
  ]),
  definition("billing.credit_note.create", "billing", "credit_note", "create", [
    "tenant",
    "legal_entity",
  ]),
  definition("billing.supplier_bill.create", "billing", "supplier_bill", "create", [
    "tenant",
    "legal_entity",
  ]),
  definition("billing.document.read", "billing", "document", "read", ["tenant", "legal_entity"]),
  definition("billing.settlement.apply", "billing", "settlement", "apply", [
    "tenant",
    "legal_entity",
  ]),
  definition("billing.imported_artifact.import", "billing", "imported_artifact", "import", [
    "tenant",
    "legal_entity",
  ]),
  definition("billing.opening_item.load", "billing", "opening_item", "load", [
    "tenant",
    "legal_entity",
  ]),
  definition("billing.print_layout.configure", "billing", "print_layout", "configure"),
  definition("settlement.payment_term.configure", "settlement", "payment_term", "configure"),
  definition("settlement.payment_term.read", "settlement", "payment_term", "read"),
  definition("settlement.payment.receive", "settlement", "payment", "receive", [
    "tenant",
    "legal_entity",
  ]),
  definition("settlement.payment.make", "settlement", "payment", "make", [
    "tenant",
    "legal_entity",
  ]),
  definition("settlement.report.read", "settlement", "report", "read", ["tenant", "legal_entity"]),
  definition("settlement.bank_statement.import", "settlement", "bank_statement", "import", [
    "tenant",
    "legal_entity",
  ]),
  definition("settlement.bank_statement.reconcile", "settlement", "bank_statement", "reconcile", [
    "tenant",
    "legal_entity",
  ]),
  definition("approvals.policy.read", "approvals", "policy", "read"),
  definition("approvals.policy.configure", "approvals", "policy", "configure"),
  definition("approvals.request.read", "approvals", "request", "read", ["tenant", "legal_entity"]),
  definition("accounting.exchange_rate.configure", "accounting", "exchange_rate", "configure"),
  definition("accounting.exchange_rate.read", "accounting", "exchange_rate", "read"),
  definition("approvals.delegation.revoke", "approvals", "delegation", "revoke"),
  definition("situations.situation.read", "situations", "situation", "read", [
    "tenant",
    "legal_entity",
  ]),
  definition("situations.situation.assign", "situations", "situation", "assign", [
    "tenant",
    "legal_entity",
  ]),
  definition("situations.situation.detect", "situations", "situation", "detect"),
  definition("situations.flow.own", "situations", "flow", "own", ["tenant", "legal_entity"]),
  definition("situations.flow.supervise", "situations", "flow", "supervise", [
    "tenant",
    "legal_entity",
  ]),
  definition("situations.calendar.configure", "situations", "calendar", "configure", [
    "tenant",
    "legal_entity",
  ]),
  definition("helpdesk.ticket.create", "helpdesk", "ticket", "create", ["tenant", "legal_entity"]),
  definition("helpdesk.ticket.read", "helpdesk", "ticket", "read", ["tenant", "legal_entity"]),
  definition("helpdesk.ticket.assign", "helpdesk", "ticket", "assign", ["tenant", "legal_entity"]),
  definition("helpdesk.ticket.resolve", "helpdesk", "ticket", "resolve", [
    "tenant",
    "legal_entity",
  ]),
  definition("helpdesk.incident.coordinate", "helpdesk", "incident", "coordinate"),
  definition("localization_id.setup.apply", "localization_id", "setup", "apply"),
  definition("onboarding.import.stage", "onboarding", "import", "stage"),
  definition("onboarding.import.read", "onboarding", "import", "read"),
  definition("onboarding.import.rehearse", "onboarding", "import", "rehearse"),
  definition("onboarding.import.apply", "onboarding", "import", "apply"),
  definition(
    "communication.historical_dispatch.record",
    "communication",
    "historical_dispatch",
    "record",
  ),
  definition("communication.communication.read", "communication", "communication", "read"),
  definition("communication.communication.send", "communication", "communication", "send"),
  definition("procurement.supplier_price.configure", "procurement", "supplier_price", "configure", [
    "tenant",
    "legal_entity",
  ]),
  definition("procurement.supplier_price.read", "procurement", "supplier_price", "read", [
    "tenant",
    "legal_entity",
  ]),
  definition("procurement.purchase_return.create", "procurement", "purchase_return", "create", [
    "tenant",
    "legal_entity",
  ]),
  definition("procurement.purchase_order.approve", "procurement", "purchase_order", "approve", [
    "tenant",
    "legal_entity",
  ]),
  definition("authorization.role.read", "authorization", "role", "read"),
  definition("authorization.role.configure", "authorization", "role", "configure"),
  definition("authorization.role.assign", "authorization", "role", "assign"),
  definition("authorization.team.read", "authorization", "team", "read"),
  definition("authorization.team.create", "authorization", "team", "create"),
  definition("authorization.team.update", "authorization", "team", "update"),
  definition("authorization.team_membership.add", "authorization", "team_membership", "add"),
  definition("authorization.team_membership.remove", "authorization", "team_membership", "remove"),
]

const capabilityIdSet = new Set<string>(CapabilityIds)

export const isKnownCapability = (value: string): value is Capability => capabilityIdSet.has(value)

export const getCapabilityDefinition = (value: Capability) =>
  CapabilityDefinitions.find((definition) => definition.id === value)

/** The capabilities among these that cannot be limited to one legal entity (ADR-0187). */
export const tenantOnlyCapabilities = (capabilities: Iterable<Capability>) =>
  [...capabilities].filter(
    (capability) => !getCapabilityDefinition(capability)?.scope.includes("legal_entity"),
  )

export const AuthorizationCapabilities = {
  capabilityGrant: "authorization.capability.grant",
  tenantMembershipAdd: "authorization.tenant_membership.add",
  tenantMembershipRead: "authorization.tenant_membership.read",
  tenantMembershipSuspend: "authorization.tenant_membership.suspend",
  tenantMembershipActivate: "authorization.tenant_membership.activate",
  tenantMembershipRemove: "authorization.tenant_membership.remove",
  roleRead: "authorization.role.read",
  roleConfigure: "authorization.role.configure",
  roleAssign: "authorization.role.assign",
  teamRead: "authorization.team.read",
  teamCreate: "authorization.team.create",
  teamUpdate: "authorization.team.update",
  teamMembershipAdd: "authorization.team_membership.add",
  teamMembershipRemove: "authorization.team_membership.remove",
} as const
