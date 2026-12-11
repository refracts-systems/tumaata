# Proposal: Close the Flexibility, Rule-Depth, and Approval-Routing Gaps

> **Accepted on 11 December 2026, with the refinements below.** Nothing here is built, and nothing
> here is a current rule until its ADR is accepted. Print layouts
> ([ADR-0173](../decisions/0173-let-tenants-configure-print-layouts.md)) and approval resolvers
> ([ADR-0174](../decisions/0174-narrow-approval-steps-with-resolvers.md)) are accepted; their rules
> live in the owner documents those ADRs name. Work on priority 1 and then priority 2 may start.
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
definitions and its validation rules. Printed templates come first (ADR-0173): they are the most
visible, and the browser print sheet can apply them before the PDF renderer is active.

### Printed templates: what is left

The foundation is built for the customer invoice
([`BIL-PRINT-1`](../../erp/modules/billing/RULES.md#bil-print-1-a-customer-invoice-prints-with-the-layout-it-was-issued-with)):
versioned layouts, options limited to what the manifest releases, and the version recorded on each
posted invoice. A tenant chooses the released optional fields, the line columns and their order,
header and footer text, and the paper size, but only through the API. In order, what is left:

1. A settings screen for the invoice layout, once its mockup is accepted. Until then no tenant user
   can change a layout without calling the API.
2. Custom fields as print options, so a field a tenant defined under ADR-0109 can be chosen for the
   printed document without code.
3. The logo (needs an asset store) and the legal entity's address block.
4. Further document types: the delivery note, and the purchase order once it has a print sheet.
5. Document language (ADR-0144 decision 5).

Free positioning of fields and a server PDF renderer are not on this list: ADR-0173 rules out free
templates, and the renderer stays behind the ADR-0122 gates.

The notification and webhook ADRs require, as a precondition, a catalog of each module's committed
events: a tenant can only filter on an event that is published and documented.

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
- The exception goes by default to the holders of `approvals.policy.configure`; a policy may also
  name the team that receives it.
- **A policy with a resolver is simulated before activation.** This is an acceptance criterion, not
  an option: activation is refused without a simulation of the same policy version.

This changes ADR-0128 decision 3, which now treats `candidates` as display advice only;
ADR-0174 makes the change. The first resolver is `direct_manager`. Its fact is a manager on the
tenant membership, owned by Identity, set by an administrator or mapped from a directory, and later
written by `extensions/hr` through the same command, so the extension point has a used
implementation before HR exists.

One related item waits on other work:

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
| Employment | `extensions/hr` | Positions, leave, attendance, employment terms; it sets the manager on the membership through Identity (ADR-0174) |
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

1. Which declarative kind after printed templates does the pilot customer ask for first?
2. Does the first payroll customer accept an integration, which would remove the payroll engine from
   the plan?
