import type { Capability } from "./contract.ts"
import { ExtensionRoleCapabilities, ExtensionRoles } from "./extensions.gen.ts"
import type { GrantScope } from "./role-contract.ts"

/**
 * A role that tumaata proposes (ADR-0199 decision 8). A tenant copies it and owns the copy. Each
 * capability names the version of the template that brought it, so a later version can show what is new.
 */
export type RoleTemplate = {
  readonly key: string
  readonly version: number
  /** The narrowest place that a grant of it can be limited to. */
  readonly scope: GrantScope
  readonly capabilities: Partial<Record<Capability, number>>
}

/** The first version of a template: every capability came with it. */
const first = (
  key: string,
  scope: RoleTemplate["scope"],
  capabilities: ReadonlyArray<Capability>,
): RoleTemplate => ({
  key,
  version: 1,
  scope,
  // SAFETY: the entries are built from capabilities.
  capabilities: Object.fromEntries(capabilities.map((id) => [id, 1])) as Partial<
    Record<Capability, number>
  >,
})

/** The next version of a template, with the capabilities that came with it. */
const extended = (
  template: RoleTemplate,
  capabilities: ReadonlyArray<Capability>,
): RoleTemplate => {
  const version = template.version + 1

  return {
    ...template,
    version,
    // SAFETY: the entries are built from capabilities.
    capabilities: Object.fromEntries([
      ...Object.entries(template.capabilities),
      ...capabilities.map((id) => [id, version] as const),
    ]) as Partial<Record<Capability, number>>,
  }
}

/**
 * The roles of the example company in docs/design/roles-and-duties.md. A role can be limited only as
 * far as its widest capability, so what a whole company shares (`shared_records`), sets once
 * (`price_manager`, `party_records`, `finance_policies`), or keeps per legal entity (`warehouse_documents`) stands
 * apart from the daily work. A person holds several: warehouse staff hold `warehouse_staff` for their
 * warehouse, `warehouse_documents` for its legal entity, and `shared_records`. A test does the daily
 * work of a company with these roles alone. To change one, raise its version and give each new
 * capability that version.
 */
const dailyRoles: ReadonlyArray<RoleTemplate> = [
  extended(
    first("shared_records", "tenant", [
      "accounting.account.read",
      "inventory.item.read",
      "party.party_relationship.read",
      "party.read",
      "product.product.read",
      "sales.price_list.read",
      "settlement.payment_term.read",
      "tax.tax_code.read",
    ]),
    // ADR-0308: every screen asks which features its company has on.
    ["features.feature.read"],
  ),
  extended(
    first("sales", "legal_entity", [
      "sales.customer.read",
      "sales.order.confirm",
      "sales.order.create",
      "sales.order.read",
      "sales.quotation.create",
      "sales.quotation.decide",
      "sales.quotation.read",
      "sales.quotation.send",
    ]),
    // ADR-0221: whoever sells promises the day.
    ["sales.order_advance.request", "sales.order_date.record"],
  ),
  extended(
    first("sales_manager", "legal_entity", [
      "sales.customer.create",
      "sales.customer.read",
      "sales.order.cancel",
      "sales.order.read",
      "sales.quotation.read",
    ]),
    // ADR-0200: what becomes of missing and returned goods, and what a customer is invoiced on.
    ["sales.customer_return.request", "sales.invoicing_term.configure"],
  ),
  first("price_manager", "tenant", [
    "sales.customer_group.configure",
    "sales.price_list.configure",
  ]),
  extended(
    first("buyer", "legal_entity", [
      "accounting.document_journal.post",
      "accounting.legal_entity.read",
      "inventory.stock.issue",
      "procurement.purchase_order.confirm",
      "procurement.purchase_order.create",
      "procurement.purchase_order.read",
      "procurement.purchase_return.create",
      "procurement.supplier_price.read",
    ]),
    // ADR-0221: whoever buys asks for the day and hears the supplier's.
    ["procurement.purchase_order_date.record"],
  ),
  first("purchasing_manager", "legal_entity", [
    "procurement.purchase_order.cancel",
    "procurement.purchase_order.read",
    "procurement.supplier_account.create",
    "procurement.supplier_price.configure",
    "procurement.supplier_price.read",
  ]),
  extended(
    first("warehouse_staff", "warehouse", [
      "inventory.stock.count",
      "inventory.stock.issue",
      "inventory.stock.read",
      "inventory.stock.receive",
      "inventory.stock_condition.hold",
      "inventory.stock_transfer.create",
      "inventory.warehouse.read",
      "procurement.purchase_receipt.receive",
      "sales.delivery.record",
    ]),
    ["sales.customer_return.receive", "sales.delivery_proof.record"],
  ),
  first("warehouse_documents", "legal_entity", [
    "accounting.document_journal.post",
    "procurement.purchase_order.read",
    "sales.order.read",
  ]),
  first("warehouse_manager", "warehouse", [
    "inventory.stock.adjust",
    "inventory.stock.read",
    "inventory.stock.release",
    "inventory.stock.reserve",
    "inventory.stock_condition.release",
    "inventory.stock_transfer.complete",
    "inventory.stock_transfer.confirm",
    "inventory.warehouse.read",
  ]),
  extended(
    first("receivables", "legal_entity", [
      "accounting.document_journal.post",
      "billing.credit_note.create",
      "billing.customer_invoice.create",
      "billing.document.read",
      "billing.settlement.apply",
      "sales.customer.read",
      "sales.order.read",
      "settlement.bank_statement.import",
      "settlement.bank_statement.reconcile",
      "settlement.payment.receive",
      "settlement.report.read",
    ]),

    [
      "accounting.legal_entity.read",
      "communication.reminder.read",
      "communication.reminder_run.start",
      "communication.reminder_hold.set",
    ],
  ),
  extended(
    extended(
      first("payables", "legal_entity", [
        "accounting.document_journal.post",
        "billing.document.read",
        "billing.settlement.apply",
        "billing.supplier_bill.create",
        "procurement.purchase_order.read",
        "settlement.payment.make",
        "settlement.report.read",
      ]),
      // Whoever credits a customer does not also send the money (ADR-0200).
      ["settlement.refund.pay"],
    ),
    ["billing.missing_goods.clear"],
  ),
  first("accountant", "legal_entity", [
    "accounting.journal.post",
    "accounting.journal.read",
    "accounting.ledger.read",
    "accounting.legal_entity.read",
    "accounting.period.read",
  ]),
  extended(
    // Whoever pays a supplier does not approve it (ADR-0258).
    extended(
      first("finance_manager", "legal_entity", [
        "accounting.journal.read",
        "accounting.ledger.read",
        "accounting.legal_entity.read",
        "accounting.period.close",
        "accounting.period.open",
        "accounting.period.read",
        "approvals.request.read",
        "procurement.purchase_order.approve",
        "procurement.purchase_order.read",
        "sales.credit_limit.configure",
        "settlement.report.read",
      ]),

      [
        "communication.reminder.read",
        "communication.reminder_policy.configure",
        // Whoever records money does not also undo it (ADR-0209).
        "accounting.document_journal.post",
        "billing.document.read",
        "billing.settlement.apply",
        "settlement.payment.reverse",
      ],
    ),
    ["settlement.payment.approve", "billing.missing_goods.approve"],
  ),
  extended(
    extended(
      first("finance_director", "legal_entity", [
        "accounting.ledger.read",
        "accounting.legal_entity.read",
        "accounting.opening_balance.post",
        "approvals.request.read",
        "procurement.purchase_order.approve",
        "procurement.purchase_order.read",
        "settlement.report.read",
      ]),

      ["accounting.migration.sign_off"],
    ),
    [
      "billing.bill_control.configure",
      "settlement.payment.approve",
      "billing.missing_goods.approve",
    ],
  ),
  extended(
    extended(
      first("finance_policies", "tenant", [
        "approvals.policy.configure",
        "approvals.policy.read",
        "settlement.payment_term.configure",
      ]),
      ["insights.kpi_target.set"],
    ),
    // The second person of a supplier's bank account (ADR-0199 decision 7).
    ["party.party_bank_account.confirm", "party.read"],
  ),
  first("party_records", "tenant", [
    "party.create",
    "party.party_address.add",
    "party.party_bank_account.add",
    "party.party_contact.add",
    "party.party_identifier.attach",
    "party.party_relationship.create",
    "party.party_relationship.read",
    "party.party_role.assign",
    "party.read",
  ]),
  first("director", "legal_entity", [
    "accounting.ledger.read",
    "accounting.legal_entity.read",
    "inventory.stock.read",
    "procurement.purchase_order.read",
    "sales.order.read",
    "settlement.report.read",
    "situations.situation.read",
  ]),
  extended(
    first("access_administrator", "tenant", [
      "authorization.access_review.decide",
      "authorization.access_review.open",
      "authorization.duty_rule.read",
      "authorization.role.assign",
      "authorization.role.configure",
      "authorization.role.read",
      "authorization.team.create",
      "authorization.team.read",
      "authorization.team.update",
      "authorization.team_membership.add",
      "authorization.team_membership.remove",
      "authorization.tenant_membership.activate",
      "authorization.tenant_membership.add",
      "authorization.tenant_membership.read",
      "authorization.tenant_membership.suspend",
      "identity.directory.read",
      "identity.membership_manager.set",
      "identity.user_account.create",
      "identity.user_account.read",
    ]),
    ["communication.email_requirement.configure", "features.feature.configure"],
  ),
]

/** Whoever reads documents also sees what outside applications report about them (ADR-0315). */
const reportReaders = new Set([
  "sales",
  "sales_manager",
  "buyer",
  "purchasing_manager",
  "warehouse_documents",
  "receivables",
  "payables",
  "finance_manager",
  "director",
])

const coreRoles = dailyRoles.map((template) =>
  reportReaders.has(template.key)
    ? extended(template, ["application_reports.report.read"])
    : template,
)

type Added = {
  readonly role: string
  readonly version: number
  readonly capabilities: ReadonlyArray<Capability>
}

type Proposed = {
  readonly key: string
  readonly scope: GrantScope
  readonly versions: ReadonlyArray<ReadonlyArray<Capability>>
}

/** A role of the core with what an extension adds to it. */
const withAdded = (template: RoleTemplate, { version, capabilities }: Added): RoleTemplate => ({
  ...template,
  version: Math.max(template.version, version),
  // SAFETY: the entries are built from capabilities, and one that the core gave keeps its version.
  capabilities: Object.fromEntries([
    ...capabilities.map((id) => [id, version] as const),
    ...Object.entries(template.capabilities),
  ]) as Partial<Record<Capability, number>>,
})

const proposed = ({ key, scope, versions: [initial = [], ...later] }: Proposed): RoleTemplate =>
  later.reduce(extended, first(key, scope, initial))

/** The roles of the core, and those of the installed extensions (ADR-0310). */
export const composeRoles = (
  roles: ReadonlyArray<RoleTemplate>,
  added: ReadonlyArray<Added>,
  more: ReadonlyArray<Proposed>,
): ReadonlyArray<RoleTemplate> => [
  ...roles.map((template) =>
    added.filter(({ role }) => role === template.key).reduce(withAdded, template),
  ),
  ...more.map(proposed),
]

export const RoleTemplates = composeRoles(coreRoles, ExtensionRoleCapabilities, ExtensionRoles)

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
  {
    key: "return_and_credit",
    first: "sales.customer_return.request",
    second: "billing.credit_note.create",
  },
  {
    key: "credit_and_refund",
    first: "billing.credit_note.create",
    second: "settlement.refund.pay",
  },
  {
    key: "receive_and_reverse",
    first: "settlement.payment.receive",
    second: "settlement.payment.reverse",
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
