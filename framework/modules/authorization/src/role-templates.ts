import type { Capability } from "./contract.ts"

/**
 * A role that tumaata proposes (ADR-0199 decision 8). A tenant copies it and owns the copy. Each
 * capability names the version of the template that brought it, so a later version can show what is new.
 */
export type RoleTemplate = {
  readonly key: string
  readonly version: number
  readonly capabilities: Partial<Record<Capability, number>>
}

/** The first version of a template: every capability came with it. */
const first = (key: string, capabilities: ReadonlyArray<Capability>): RoleTemplate => ({
  key,
  version: 1,
  // SAFETY: the entries are built from capabilities.
  capabilities: Object.fromEntries(capabilities.map((id) => [id, 1])) as Partial<
    Record<Capability, number>
  >,
})

/**
 * The roles of the example company in docs/design/roles-and-duties.md, each with what it has to read
 * for its work. To change one, raise its version and give each new capability that version.
 */
export const RoleTemplates: ReadonlyArray<RoleTemplate> = [
  first("sales", [
    "sales.customer.read",
    "sales.price_list.read",
    "sales.quotation.create",
    "sales.quotation.read",
    "sales.quotation.send",
    "sales.quotation.decide",
    "sales.order.create",
    "sales.order.confirm",
    "sales.order.read",
    "product.product.read",
    "party.read",
  ]),
  first("sales_manager", [
    "sales.customer.create",
    "sales.customer.read",
    "sales.customer_group.configure",
    "sales.price_list.configure",
    "sales.price_list.read",
    "sales.quotation.read",
    "sales.order.read",
    "sales.order.cancel",
    "product.product.read",
    "party.read",
  ]),
  first("buyer", [
    "procurement.purchase_order.create",
    "procurement.purchase_order.confirm",
    "procurement.purchase_order.read",
    "procurement.purchase_return.create",
    "procurement.supplier_price.read",
    "product.product.read",
    "party.read",
  ]),
  first("purchasing_manager", [
    "procurement.supplier_account.create",
    "procurement.supplier_price.configure",
    "procurement.supplier_price.read",
    "procurement.purchase_order.read",
    "procurement.purchase_order.cancel",
    "product.product.read",
    "party.read",
  ]),
  first("warehouse_staff", [
    "procurement.purchase_order.read",
    "procurement.purchase_receipt.receive",
    "sales.order.read",
    "sales.delivery.record",
    "inventory.warehouse.read",
    "inventory.item.read",
    "inventory.stock.read",
    "inventory.stock.count",
    "inventory.stock_condition.hold",
    "inventory.stock_transfer.create",
    "product.product.read",
  ]),
  first("warehouse_manager", [
    "inventory.warehouse.read",
    "inventory.item.read",
    "inventory.stock.read",
    "inventory.stock.adjust",
    "inventory.stock.reserve",
    "inventory.stock.release",
    "inventory.stock_condition.release",
    "inventory.stock_transfer.confirm",
    "inventory.stock_transfer.complete",
    "product.product.read",
  ]),
  first("receivables", [
    "billing.customer_invoice.create",
    "billing.credit_note.create",
    "billing.document.read",
    "billing.settlement.apply",
    "settlement.payment.receive",
    "settlement.bank_statement.import",
    "settlement.bank_statement.reconcile",
    "settlement.report.read",
    "sales.customer.read",
    "sales.order.read",
    "party.read",
  ]),
  first("payables", [
    "billing.supplier_bill.create",
    "billing.document.read",
    "billing.settlement.apply",
    "settlement.payment.make",
    "settlement.report.read",
    "procurement.purchase_order.read",
    "party.read",
  ]),
  first("accountant", [
    "accounting.legal_entity.read",
    "accounting.account.read",
    "accounting.journal.read",
    "accounting.journal.post",
    "accounting.ledger.read",
    "accounting.period.read",
  ]),
  first("finance_manager", [
    "procurement.purchase_order.read",
    "procurement.purchase_order.approve",
    "approvals.request.read",
    "accounting.legal_entity.read",
    "accounting.journal.read",
    "accounting.ledger.read",
    "accounting.period.read",
    "accounting.period.open",
    "accounting.period.close",
    "sales.credit_limit.configure",
    "settlement.payment_term.configure",
    "settlement.payment_term.read",
    "settlement.report.read",
  ]),
  first("finance_director", [
    "procurement.purchase_order.read",
    "procurement.purchase_order.approve",
    "approvals.policy.read",
    "approvals.policy.configure",
    "approvals.request.read",
    "accounting.legal_entity.read",
    "accounting.ledger.read",
    "accounting.opening_balance.post",
    "settlement.report.read",
  ]),
  first("director", [
    "accounting.legal_entity.read",
    "accounting.ledger.read",
    "sales.order.read",
    "procurement.purchase_order.read",
    "inventory.stock.read",
    "settlement.report.read",
    "situations.situation.read",
  ]),
  first("access_administrator", [
    "identity.directory.read",
    "identity.user_account.create",
    "identity.user_account.read",
    "identity.membership_manager.set",
    "authorization.tenant_membership.add",
    "authorization.tenant_membership.read",
    "authorization.tenant_membership.suspend",
    "authorization.tenant_membership.activate",
    "authorization.role.read",
    "authorization.role.configure",
    "authorization.role.assign",
    "authorization.team.read",
    "authorization.team.create",
    "authorization.team.update",
    "authorization.team_membership.add",
    "authorization.team_membership.remove",
    "authorization.duty_rule.read",
    "authorization.access_review.open",
    "authorization.access_review.decide",
  ]),
]

/** A pair of duties worth separating, with a code the client explains (ADR-0144). */
export type SuggestedDutyPair = {
  readonly key: string
  readonly first: Capability
  readonly second: Capability
}

/** Off until a tenant makes a duty rule of it (ADR-0191). No template holds both halves of a pair. */
export const SuggestedDutyPairs: ReadonlyArray<SuggestedDutyPair> = [
  {
    key: "receive_and_bill",
    first: "procurement.purchase_receipt.receive",
    second: "billing.supplier_bill.create",
  },
  {
    key: "supplier_account_and_pay",
    first: "party.party_bank_account.add",
    second: "settlement.payment.make",
  },
  {
    key: "pay_and_reconcile",
    first: "settlement.payment.make",
    second: "settlement.bank_statement.reconcile",
  },
  {
    key: "journal_and_close",
    first: "accounting.journal.post",
    second: "accounting.period.close",
  },
  { key: "count_and_adjust", first: "inventory.stock.count", second: "inventory.stock.adjust" },
  {
    key: "hold_and_release",
    first: "inventory.stock_condition.hold",
    second: "inventory.stock_condition.release",
  },
  { key: "grant_and_pay", first: "authorization.role.assign", second: "settlement.payment.make" },
]

// SAFETY: a template is written with capabilities as its keys.
export const capabilitiesOf = (template: RoleTemplate) =>
  Object.keys(template.capabilities) as Array<Capability>

/**
 * How a copy differs from its template. `added` is what came after the version the copy was last
 * compared with; `without` is what the tenant left out before; `extra` is what the tenant added.
 */
export const compareWithTemplate = (
  copy: { readonly version: number; readonly capabilities: ReadonlyArray<Capability> },
  template: RoleTemplate,
) => {
  const held = new Set(copy.capabilities)
  const absent = capabilitiesOf(template).filter((id) => !held.has(id))
  const isNew = (id: Capability) => (template.capabilities[id] ?? 0) > copy.version

  return {
    added: absent.filter(isNew),
    without: absent.filter((id) => !isNew(id)),
    extra: copy.capabilities.filter((id) => template.capabilities[id] === undefined),
  }
}
