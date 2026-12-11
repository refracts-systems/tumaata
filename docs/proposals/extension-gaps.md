# Proposal: Close the Flexibility, Rule-Depth, and Approval-Routing Gaps

> **Status:** Proposal, 11 December 2026. Nothing here is built, and nothing here is a current rule.
> Each item names the ADR it would need before work starts.
>
> **Related:** [`../architecture/plugin-architecture.md`](../architecture/plugin-architecture.md) ·
> [`./erp-module-parity-plan.md`](./erp-module-parity-plan.md) ·
> [ADR-0109](../decisions/0109-release-custom-fields-as-an-extension-point.md) ·
> [ADR-0119](../decisions/0119-date-tax-rates-with-periods-on-the-tax-code.md) ·
> [ADR-0128](../decisions/0128-adopt-tiered-approvals-and-delegation.md) ·
> [ADR-0172](../decisions/0172-keep-localizations-in-extensions.md)

tumaata keeps one owner per table, extends modules only through released contracts, and accepts no
tenant scripts ([ADR-0170](../decisions/0170-combine-capability-roles-relationships-and-typed-policies.md)).
That makes upgrades and audits safer than in suites whose add-ons may change any model. It also costs
three things a buyer comparing tumaata with Odoo or SAP will notice:

1. **Flexibility.** A customization that no released point supports waits for a tumaata release.
2. **Rule depth.** Payroll and withholding rules are not built, and each regulation change needs a
   code release.
3. **Approval routing.** A step's approver is any holder of a capability (ADR-0128). "The
   requester's direct manager approves" cannot be expressed.

This proposal ranks the remedies. It keeps the rules above, and it adds no framework capability
without a module that uses it.

## Priority 1: Ship the declarative tenant extensions first

[`plugin-architecture.md`](../architecture/plugin-architecture.md#declarative-tenant-extension) lists
seven declarative kinds: custom fields, layouts, approval policies, reports, notifications, webhooks,
and safe automations. Custom fields (ADR-0109, for Product and the Sales customer) and approval
policies (ADR-0128) exist. The others do not.

Most consultant work on a mid-market ERP adds a field, moves it on a form, changes a printed
template, sends a message when something happens, or adds an approval tier. None of that needs code,
and each is a kind already on the list. The proposal is to build the remaining kinds before any new
code-level extension point, in this order:

| Order | Kind | First use | What it adds beyond today |
|---|---|---|---|
| 1 | Custom fields on more documents | Supplier, purchase order, sales order | ADR-0109 points released by their owners; no framework change |
| 2 | Printed templates | Invoice, delivery note, purchase order | Tenant layout of the PDF templates in [`document-rendering.md`](../architecture/document-rendering.md), including custom fields |
| 3 | Notifications | "Tell the credit team when an invoice above an amount is issued" | A filter on a committed event and a recipient that is a team or a capability holder |
| 4 | Webhooks | Send a committed event to a customer's system | A tenant-configured target for events, through the existing integrations runtime |

Each kind validates on save, cannot change an owner's invariant, and has no formulas or scripts, as
ADR-0109 decision 3 already requires for fields. Each needs its own ADR naming the owner of its
definitions.

## Priority 2: Let a resolver narrow an approval step

The need is "the requester's direct manager approves", and later "the project manager" or "the cost
centre owner". SAP routes approvals from its organization model, and Odoo's approval add-ons commonly
read a manager from the employee record (neither checked here). In both, approvals depend on
human-resources data.

The proposal keeps approvals independent of any HR module:

- A policy step may name a **resolver** in addition to its `approverCapability`. A resolver is an
  extension point owned by Approvals that answers "who may decide this step for this document".
- **The deciders are the resolver's answer intersected with the holders of the step's capability.**
  The capability stays the authority; a resolver can only narrow it, never grant it. Delegation and
  separation of duties apply as in ADR-0128 decisions 4 and 5.
- **An empty answer fails closed.** The step cannot be decided, and the request appears as an
  exception to the policy owner with the reason "no approver resolved". It never falls back to all
  holders, because a silent fallback would let an approval pass that the tenant meant to route.
- A step with no resolver behaves exactly as today.

This changes ADR-0128 decision 3, which now treats `candidates` as display advice only. The ADR is
written when the first resolver exists, as the extraction rule requires. That resolver is the direct
manager, supplied by `extensions/hr` (see below), by a directory attribute mapped through
[`identity-and-principals.md`](../architecture/identity-and-principals.md), or entered by an
administrator.

Two related items wait on other work:

- **Before activating a policy, run it against recent documents** and show how many would go to each
  approver and how many would have none. This answers most requests for scripted rules by letting the
  tenant see the effect first.
- **Scoped steps** (a branch's purchase orders approved by that branch's manager) need scoped grants,
  which [ADR-0130](../decisions/0130-adopt-organization-units-and-read-only-consolidation.md) records
  do not exist yet.

## Priority 3: Keep regulated rules as dated data with conformance tests

Tax rates already carry validity periods on the tax code (ADR-0119). The proposal extends the same
pattern to every regulated figure a localization owns:

- **Rates, ceilings, and thresholds are dated rows, not code.** A regulation change ships as a data
  release with an effective date; earlier periods keep computing with the earlier figures.
- **Where a regulation publishes worked examples, they become tests.** The localization's tests
  reproduce each example exactly, so a rule is accepted by matching the regulator's own numbers.
- **Integrate before building.** Where a mature local provider exists (payroll, withholding filing,
  e-Faktur submission), tumaata connects through a versioned adapter
  ([ADR-0013](../decisions/0013-version-external-standard-adapters.md)) and keeps the journal,
  approval, and audit. tumaata builds the rule itself only when a named customer needs it and the
  integration is measured as insufficient.

## Placement of HR and payroll

The parity plan keeps an HR module in `extensions/` for later and payroll out of the flagship ("No in
flagship", a localization extension or a partner integration). Read with ADR-0172, which releases
`localization_id` with tumaata, payroll rules cannot go into `localization_id`. The placement this
proposal expects is:

| Layer | Place | Owns |
|---|---|---|
| People | Core: Party role `employee`, Identity, teams (ADR-0171), organization units (ADR-0130) | Who a person is, and what they may do |
| Employment | `extensions/hr` | Positions, direct manager, leave, attendance, employment terms |
| Payroll engine | `extensions/payroll` | Pay periods, pay components, payslips, the approved pay run |
| Country payroll rules | `extensions/payroll_<country>`, or a partner adapter | Income tax on wages, social security contributions, statutory bonuses, year-end statements |

The core never imports these extensions. The pay run reaches the core through released points:
Approvals for the run, Accounting posting rules ([ADR-0096](../decisions/0096-adopt-posting-rules-and-legal-entity-ledger.md))
for the wage journal, and Settlement for the transfers. Reading pay figures needs its own capability,
and releasing a payment already requires step-up
([ADR-0169](../decisions/0169-select-the-identity-provider-by-deployment-model.md)).

The ADR that fixes this placement is written when HR or payroll is taken on; until then this table
is a proposal, and the parity plan remains the owner of "later" and "not in the flagship".

## Also considered

- **A catalog of committed events per module**, so an extension can react without a new extension
  point. Useful whatever else is chosen; it belongs to the modules' documentation, not a new system.
- **Experimental extension points**, released with no compatibility promise until two extensions use
  them. Faster for partners, but a point that many tenants rely on becomes stable in practice whatever
  its label says. Not proposed now.
- **A localization starter**: an extension template, the list of points a localization fills, and its
  conformance tests. Worth doing when a second localization starts, not before.

## Open questions

1. Is the policy owner the right recipient of a "no approver resolved" exception, or the requester's
   team?
2. Which declarative kind does the pilot customer ask for first?
3. Does the first payroll customer accept an integration, which would remove the payroll engine from
   the plan?
