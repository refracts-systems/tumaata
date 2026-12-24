# Company Org Charts for Ticketing and ERP Design

> **Status:** Reference and brainstorming input. Not binding: nothing here changes a rule, a
> contract, or the roadmap. Companies, headcounts, and ticket volumes are made up scenarios. What
> tumaata has was last checked against the code on 24 December 2026; the Odoo and SAP lines were
> checked against the parity plan only.
>
> **Purpose:** Fourteen organization charts, from a four-person company to a global group, each
> with the ticket flows that cross it and what tumaata does and does not offer today. It is the
> material a designer reads before drawing screens for roles, inboxes, and scopes.
>
> **Related documents**
>
> - Scope contract: [`../architecture/architecture-spec-v4.md`](../architecture/architecture-spec-v4.md#scope-and-user-account-contract)
> - Authorization: [`../architecture/authorization.md`](../architecture/authorization.md)
> - Scope and identity decisions: [`../decisions/0021-define-p0-scope-and-identity-model.md`](../decisions/0021-define-p0-scope-and-identity-model.md)
> - Odoo and SAP functional map: [`../proposals/erp-module-parity-plan.md`](../proposals/erp-module-parity-plan.md)
> - Communication platform: [`../architecture/communication.md`](../architecture/communication.md)
> - Process Studio (deferred): [`../architecture/process-studio.md`](../architecture/process-studio.md)
> - Search: [`../architecture/search-architecture.md`](../architecture/search-architecture.md)
> - Design system and screens: [`../architecture/design-system.md`](../architecture/design-system.md), [`./tumaata/README.md`](./tumaata/README.md)

The charts became the A boards of the [mockups](./tumaata/README.md): A1 (C1, C2), A2 (C3, C4, C5, C7),
A3 (C8, C9, C10), A4 (C11), A5 (C6, C14), A6 (C12), and A7 (C13, and the Board of C9).

## 1. How to use this file

Read section 2 once: it is the identity tumaata already has, with its sources. Then read the charts in order, or jump to the size nearest the customer being designed for. Every chart has the same five parts, so two charts can be set side by side.

1. **Org chart.** Who reports to whom, and where the legal entities and sites are.
2. **Ticket flows.** The kinds of ticket that exist at this size, who raises, approves, resolves, and where it escalates.
3. **In tumaata.** The scope tree, roles, approvals, and modules the chart would use, and what is missing. Capability names are illustrative and follow the `module.object.verb` shape.
4. **Odoo and SAP.** How the same company is usually covered, taken from the parity plan, not from memory of either product.
5. **Design hooks.** Questions a screen design has to answer for this size.

Roles carry the Indonesian title where it is common (Direktur Utama, HRD, Komisaris), because that is how the people in these companies name themselves. Companies, headcounts, and ticket volumes are made up scenarios.

## 2. What tumaata already says about identity

Everything below is existing, and each line names its source. A chart may use more than this, but the extra is marked as a gap in section 7.

| Fact | Source |
| --- | --- |
| The scope tree is Tenant, then Legal Entity, then optional Branch and Warehouse. In P0 a legal entity is one-to-one with an organization, and a warehouse belongs to a legal entity. A tree of organization units (group, business unit) sits above legal entities. A unit selects entities for reading and never acts. | `docs/architecture/architecture-spec-v4.md`, Scope and User Account Contract; ADR-0130 |
| The model lets a grant be limited to tenant, legal entity, branch, warehouse, department, cost center, project, owned records, one resource, or a hierarchy subtree. Built today: a role grant covers the whole tenant or one legal entity. Warehouse comes next, then branch. | `docs/architecture/authorization.md`, Scope; ADR-0187 |
| Permissions are business capabilities (`accounting.invoice.approve`). Broad `manage`, `admin`, and `full_access` are forbidden. | `authorization.md`, Permission Shape |
| A role bundles capabilities, and scope is a property of the grant. Role variants such as `FINANCE_MANAGER_PT_A_JAKARTA` are not allowed: one role, several scoped grants. A role is granted to a person or to a flat team. | `authorization.md`, Scope and Teams; ADR-0171 |
| Separation of duties is a policy layer: the creator is not the approver, and an amount above a threshold needs a designated approver. | `authorization.md`, Process Execution Authority and Separation of Duties |
| Principals are human, service, process, or delegated. A delegated principal keeps the delegating authority, scope, expiry, and reason. Machine and delegated principal context is still target design; approval delegation is built. | same |
| A party holds tenant-wide roles such as customer, supplier, employee, or partner. A role or relationship never grants authorization by itself. | `docs/decisions/0021-define-p0-scope-and-identity-model.md` |
| An approval policy is an ordered list of up to ten steps, each with an amount range and an approver capability. The requester decides no step, and one person decides only one step. An approver can delegate for a range of days, and a step can be narrowed to the requester's direct manager. Purchase orders, supplier bill variances, and the discount of a quotation ask for approval, the last by percent instead of amount. The link to human tasks in a process is open. | `framework/modules/approvals`; ADR-0128, ADR-0174, ADR-0195 |
| The process engine is deferred until order-to-cash and procure-to-pay run end to end. | `AGENTS.md`; `docs/architecture/process-studio.md` |
| Messages go through an outbox, and delivery attempts are kept in an append-only log. No production e-mail provider is configured. The activity timeline is designed as a projection and is not built. | `docs/architecture/communication.md`; ADR-0138 |
| Support tickets are named as lexical search content. A search result is a candidate, never proof of authorization. | `docs/architecture/search-architecture.md` |
| Helpdesk is an extension with working code. HR core and leave belong in an extension that does not exist yet. Payroll is not in the flagship. Group figures are a read in the group currency; statutory consolidation is not planned, and intercompany transactions are later. | `extensions/helpdesk`; ADR-0130, ADR-0132, ADR-0139; `docs/proposals/erp-module-parity-plan.md` |
| Employees are a party role. Manufacturing and projects have an accepted first scope and no code. Expenses, quality, and maintenance are later modules or extensions. | Parity plan; ADR-0135 |

So: **tumaata has a small ticketing module, the `extensions/helpdesk` extension.** A ticket has a number per legal entity, a free-text category, a priority (also from impact and urgency), an assignee, a status, three tiers, a history that cannot be changed, and two clocks in service time: first response and resolution. A question to the requester pauses the resolution clock. Incidents group tickets, and a shift hands its tickets over when the next person accepts. It is reachable over HTTP only: the web application has no ticket screen. Team queues, problem and change records, on-call, and requesters without a user account do not exist, so those parts of the charts remain design objects.

## 3. Vocabulary used in the charts

| Term | Meaning here |
| --- | --- |
| Ticket | A request or a problem with an owner, a state, a queue, and a history. Used only when no business document carries the work (see "Not everything is a ticket" below). |
| Requester | The person, or the service principal, that raises it. |
| Queue | The set of tickets a team may pick up. A queue is scoped, not global. |
| Resolver | The person who does the work. |
| Approver | The person whose approval a rule requires before the work or the payment. |
| Escalation | Moving a ticket to a higher tier, a more senior person, or another team. |
| Dotted line | A reporting or approval line that crosses the formal hierarchy. |
| SoD | Separation of duties: the same person may not raise and approve. |
| Scope tag | `[T]` tenant, `[LE]` legal entity, `[BR]` branch, `[WH]` warehouse, `[DEP]` department, `[CC]` cost center, `[PRJ]` project, `[REC]` own records, `[SUB]` hierarchy subtree. |
| Situation | A problem the system detects that has no owner yet, such as invoices held past 30 days. Once someone takes it or is assigned it, it becomes a task on the documents it concerns, or a ticket only if no document carries it. |
| Depth | How far a person goes into a flow: operate (does the steps), own (answers for the flow and its team), or oversee (watches across flows and decides the rare, large things). One role can follow a flow at any depth. |

Ticket kinds used across the charts: **access** (account, role, permission), **device** (laptop, phone), **leave and HR**, **purchase request**, **expense claim**, **finance exception** (invoice variance, payment hold), **incident** (something is broken), **problem** (why it keeps breaking), **change** (a planned risky change), **security**, **audit finding**, **legal and compliance**.

### Not everything is a ticket

Most work in an ERP already has a home: the business document whose state it changes. If a document carries the state, the work is a task on that document; a ticket is only for work that has no document of its own. The charts draw every arrow as a flow, but in tumaata most of those arrows are not tickets.

| What arrives | What it becomes in tumaata | Where the person sees it | Examples in the charts |
| --- | --- | --- | --- |
| A step on a business document: approve, review, confirm, post | A task on that document (PO, invoice, sales order, journal), with the rule that routed it | Needs action; the history stays in the document's timeline | C3 PO above Rp 100 jt; C3 supplier bill that differs from receipt; C13 manual journal needing a second person |
| An exception the system detects | A situation, until someone takes it; then a task on the documents it concerns | Unowned situations, escalating by depth on a clock | C3 stock exceptions; C4 cash differences; C9 invoices held past 30 days |
| A request with no business document behind it | A ticket, in the helpdesk extension | The ticket queue, and the requester's own list | C1 laptop broke; access for a new hire; leave and HR requests |
| IT operations work: incident, problem, change | A ticket with a due date, grouped under an incident; problem and change records are a gap | The ticket queue by tier | C6 and C14 incidents and change board |
| A control record: audit finding, whistleblower report | A record with an owner, a due date, and restricted visibility; ticket-like, but owned by audit or compliance | The owner's Needs action; the committee's list | C9 and C13 audit findings; C13 whistleblower report |
| An announcement or a policy change | A message through the outbox, with no owner state | Notifications and the activity timeline | C9 Group HRD policy change |

A test for any arrow: if closing it means changing a document's state, it is a task on that document, not a ticket.

## 4. The charts

### C1. Four-person company

Scenario: a software studio. Four people, one legal entity, no branch, no warehouse. Everyone does everything, and the owner approves what matters.

```text
CEO (Direktur Utama)
├── Director (Direktur)            finance, contracts, bank
├── HRD                            people, leave, devices
└── Senior Engineer                builds, deploys, supports customers
```

**Ticket flows**

```text
Senior Engineer ──"laptop broke"──────────▶ HRD (device) ─────▶ closed
HRD ──"new hire needs accounts"──────────▶ Senior Engineer (access) ─▶ closed
Anyone ──"buy a license, Rp 3 jt"────────▶ Director ───────────▶ bought
Customer ──"bug"─────────────────────────▶ Senior Engineer ───▶ closed
CEO ──"approve the contract"─────────────▶ CEO signs; Director files
```

- Four ticket kinds cover the company: access, device, purchase, incident.
- Escalation is a message to the CEO. There is no queue, no SLA, no tier.

**In tumaata**

- Scope: tenant only `[T]`; one legal entity; no branch. A single `employee` party role per person.
- Grants: four roles at tenant scope. The Director holds the purchase and bill capabilities; the CEO holds the approval capability for amounts above a small threshold; the Senior Engineer holds `authorization.role.assign` only if the studio accepts that an engineer grants access (the alternative is the CEO).
- Approvals: one threshold policy per subject type. SoD still applies: the CEO cannot approve a purchase the CEO raised, so in a four-person company the Director raises and the CEO approves, or the reverse.
- Tickets: helpdesk can record "laptop broke" with a category, a priority, and a due date. Gap: there is no ticket screen in the web application.

**Odoo and SAP.** Odoo covers this with a few apps and one company; SAP Business One is the nearest SAP fit. Helpdesk would be a separate Odoo app, which the parity plan marks as outside the flagship.

**Design hooks**

- One inbox, not four workspaces. Is "my tickets" the home screen?
- With so few people, SoD forces a person to switch hats. How does a screen show "you raised this, so someone else must approve" without a dead end?
- Does a tiny company need roles at all, or only a list of people with a short list of powers?

### C2. Startup, 25 people

Scenario: a product startup. One legal entity, one office. Engineers outnumber everyone, and a part time accountant keeps the books.

```text
CEO
├── CTO
│   ├── Senior Engineer (platform)
│   ├── Senior Engineer (product)
│   ├── Engineers (x8)
│   └── Designer (x2)
├── Head of Operations
│   ├── Customer Support (x3)
│   └── Office Admin
├── HRD
└── Finance (part time, external accountant)
```

**Ticket flows**

```text
Customer ─▶ Support (L1) ─▶ Senior Engineer (L2) ─▶ CTO     incident, 3 tiers in 3 people
Engineer ─▶ Office Admin ─▶ Head of Operations              device, purchase up to a limit
Anyone ─▶ HRD ─▶ CEO                                        leave beyond policy, salary
Engineer ─▶ CTO                                             access to production
Head of Operations ─▶ Finance ─▶ CEO                        purchase above Rp 10 jt
```

- Two real queues appear: customer support and internal requests.
- Production access is the first ticket that needs a second person on purpose.

**In tumaata**

- Scope: tenant `[T]`. Engineering and Support can be teams that receive roles. `[DEP]` is named in the model and cannot limit a grant yet.
- Approvals: a purchase policy with two amount bands covers this (Head of Operations up to a limit, CEO above it). Each band is a step with its own approver capability.
- External accountant: a human principal with read and post capabilities and no approval capability.
- Customer tickets: the requester is a customer party, not a user. That is a different identity from every internal ticket. Helpdesk takes tickets from signed-in users only, so a customer cannot raise one.

**Odoo and SAP.** Odoo Helpdesk plus Approvals; SAP is rarely chosen at this size.

**Design hooks**

- Two inboxes with different vocabulary (customer problem, internal request). One screen or two?
- Is the external accountant a guest with a narrow view?
- The L1 to L2 handoff is a conversation. How much of it must be kept as history?

### C3. Trading and distribution SME, 120 people

Scenario: the flagship segment of the parity plan. One legal entity, head office and two warehouses, quote-to-cash and procure-to-pay every day.

```text
Direktur Utama
├── Direktur Operasional
│   ├── Purchasing Manager ── Buyers (x3)
│   ├── Warehouse Manager ─┬─ Warehouse A (Jakarta)   Staff (x10)
│   │                      └─ Warehouse B (Cikarang)  Staff (x8)
│   └── Logistics Coordinator ── Drivers (x6, outsourced)
├── Direktur Komersial
│   ├── Sales Manager ── Sales (x12)
│   └── Customer Service (x4)
├── Direktur Keuangan
│   ├── Finance Manager ── AR (x2), AP (x2), Tax
│   └── Accounting (x2)
├── HRD ── HR Staff (x2)
└── IT ── IT Support (x2), Senior Engineer (internal systems)
```

Depth in this chart: the same finance exception starts with AR or AP staff, goes to the Finance Manager, and reaches the Direktur Keuangan only above the threshold.

**Ticket flows**

```text
Sales ─"discount above limit"──────▶ Sales Manager ─▶ Direktur Komersial       approval
Buyer ─"PO above Rp 100 jt"────────▶ Finance Manager ─▶ Direktur Keuangan      approval
AP ─"supplier bill differs from receipt"─▶ Finance Manager                     finance exception
Warehouse ─"stock count variance"──▶ Warehouse Manager ─▶ Finance (adjust)     inventory exception
Anyone ─"reset my password"────────▶ IT Support ─▶ Senior Engineer            access
Anyone ─"give me the AR report"────▶ Finance Manager ─▶ IT (access)            access
Customer Service ─"customer disputes an invoice"─▶ AR ─▶ Finance Manager       dispute
```

- Most tickets here are approvals that come from a document (discount, PO, bill), not a free text request.
- A dispute crosses three departments and ends in a credit note.

**In tumaata**

- Scope: tenant, legal entity, two warehouses `[WH]`, department scope for Sales, Purchasing, Finance. Warehouse staff should hold stock capabilities for their warehouse only; today a stock grant can be limited to the legal entity, and warehouse grants come next.
- Approvals that exist today: purchase order above its limit, and supplier bill above its receipt. These two are the first tickets this company would see in "Needs action".
- Modules touched: `sales`, `procurement`, `inventory`, `billing`, `settlement`, `accounting`, `party`, `product`, `tax`, `localization_id`.
- Approval chains and delegation for a travelling director are built. Overdue receivables, bill mismatches, and waiting approvals are detected as situations. A quotation with a discount above the limit waits for approval (ADR-0195). Gaps: the same review on a sales order, detection of stock exceptions, grants per warehouse, and a ticket screen for IT and finance disputes.

**Odoo and SAP.** The parity plan names this segment as the target: Odoo Community's Sales, Purchase, Inventory, and Invoicing, and SAP Business One. Odoo Approvals and Helpdesk are separate apps; SAP uses flexible workflow for approvals.

**Design hooks**

- Needs action here is mostly document approvals. Is the ticket just another row in the same list?
- A warehouse manager acts in one warehouse. How does the screen make that scope obvious?
- Who sees a dispute: the one who raised it, the one resolving it, or both with different views?

### C4. Multi-branch retail company, 600 people

Scenario: one legal entity, a head office, five regional offices, and 40 branches. Branches sell and hold small stock; the regions manage them.

```text
Direktur Utama
├── Direktur Operasional
│   ├── Regional Manager ─ Region 1 ─┬─ Branch Manager ─ Branch Staff (x8)
│   │                                ├─ Branch Manager ─ Branch Staff (x8)
│   │                                └─ ... (8 branches)
│   ├── Regional Manager ─ Region 2 ... Region 5
│   └── Central Warehouse Manager ─ Central Warehouse
├── Direktur Keuangan ── Finance, Tax, Treasury
├── Direktur Merchandising ── Category Managers ── Buyers
├── HRD ── HR Business Partners (one per region)
└── IT ── Service Desk (x6), Senior Engineers (x3), Store Systems
```

**Ticket flows**

```text
Branch Staff ─"POS terminal down"──▶ Service Desk ─▶ Store Systems ─▶ vendor      incident
Branch Manager ─"stock transfer"───▶ Regional Manager ─▶ Central Warehouse       transfer
Branch Manager ─"cash difference"──▶ Regional Manager ─▶ Finance                  finance exception
Branch Staff ─"sick leave"─────────▶ Branch Manager ─▶ HR Business Partner        HR
Category Manager ─"price change"───▶ Direktur Merchandising                       approval
Regional Manager ─"new branch"─────▶ Direktur Operasional ─▶ Direktur Utama      change
```

- The branch is the unit of almost every ticket. The same incident type repeats across 40 places.
- A ticket often needs the branch and its region at once: the branch resolves, the region approves.

**In tumaata**

- Scope: tenant, legal entity, branches `[BR]`, warehouses `[WH]`, and a region as a hierarchy subtree `[SUB]`. Branches exist as records, but a grant cannot be limited to one yet. Organization units sit above legal entities, so they do not give a region over branches.
- Grants, as the model intends: a Branch Manager holds capabilities on one branch; a Regional Manager on a subtree of eight. One role, scoped grants, never "Branch Manager Jakarta 3" as a role.
- Gaps: branch grants are planned after warehouse grants, and a region over branches has no design beyond the references (`docs/architecture/reference/graph-models.md`, `ltree-notes.md`). A cash count per legal entity, with a second person for the difference, is built (ADR-0193); a drawer per branch is not, and a cash difference is not a detected situation.

**Odoo and SAP.** Odoo uses companies and warehouses; SAP uses company code, plant, and sales or purchasing organization. A branch maps to a plant or a warehouse in both.

**Design hooks**

- A regional manager works over eight branches. Is the main screen a map of branches with counts of open tickets, a list, or a queue?
- Repetition: the same incident in 12 branches is one problem. How does a screen show that?
- Switching scope should be one gesture, and the current scope must always be visible.

### C5. Manufacturer, 900 people, two plants

Scenario: one legal entity with two plants and a distribution warehouse. Production, quality, and maintenance matter as much as sales.

```text
Direktur Utama
├── Direktur Produksi
│   ├── Plant Manager (Plant 1) ─┬─ Production Supervisors (x4) ── Operators
│   │                            ├─ Quality Manager ── QC Inspectors
│   │                            └─ Maintenance Manager ── Technicians
│   ├── Plant Manager (Plant 2) ─ same shape
│   └── Supply Chain Manager ── Planner, Buyers, Warehouse (x3)
├── Direktur Komersial ── Sales, Key Accounts, Customer Service
├── Direktur Keuangan ── Finance, Cost Accounting, Tax
├── HRD ── HR, Safety (K3)
└── IT/OT ── Service Desk, Senior Engineer (ERP), OT Engineer (plant systems)
```

**Ticket flows**

```text
Operator ─"machine stopped"────────▶ Maintenance Manager ─▶ Technician ─▶ closed     work order
QC Inspector ─"batch fails"────────▶ Quality Manager ─▶ Plant Manager ─▶ hold/release quality hold
Supervisor ─"material short"───────▶ Planner ─▶ Buyer ─▶ PO approval                  procure
Technician ─"spare part, Rp 40 jt"─▶ Maintenance Manager ─▶ Supply Chain ─▶ Finance   purchase
Anyone ─"safety incident"──────────▶ Safety (K3) ─▶ Plant Manager ─▶ Direktur Produksi  incident
Planner ─"change a recipe"─────────▶ Quality Manager + Plant Manager (two approvers)   change
```

- Two tickets have no equivalent in the trading company: the quality hold and the change of a recipe or routing, which need two approvers from different functions.
- A machine stoppage is a ticket and also an inventory and cost event.

**In tumaata**

- Scope: tenant, legal entity, plants as branches or warehouses `[BR]` `[WH]`, cost centers `[CC]`.
- Modules: manufacturing has an accepted first scope (bill of materials, work order, one-step completion; ADR-0135) and starts when a pilot asks for it. Quality and maintenance are later or extensions. Only the procurement, inventory, and accounting parts exist.
- Approvals: two steps with different capabilities and different people can express "two approvers from two functions". They are decided in order, not side by side, and a policy works on an amount. A recipe change has neither an amount nor a document to approve yet.
- Gap: OT systems (plant floor) would connect through the integration surface as service principals, with no human at the keyboard.

**Odoo and SAP.** Odoo MRP, Quality, and Maintenance apps; SAP PP, QM, and PM. The parity plan marks all three "later, evidence-gated".

**Design hooks**

- Shop-floor users do not sit at a desk. A ticket from a tablet or a QR code at the machine?
- A quality hold blocks stock. The ticket has a business effect beyond its own state.
- Two approvers from two functions: the screen must show both are needed and who is missing.

### C6. Software company with tiered support, 400 people

Scenario: a SaaS company. One legal entity, two offices, and a 24-hour product. Ticketing is part of the product and of the company: customers raise tickets, engineers fix them, and a change board approves risky releases.

```text
CEO
├── CTO
│   ├── VP Engineering ─ Engineering Managers (x6) ─ Teams of 6 ─ Senior Engineers, Engineers
│   ├── Head of SRE ── SRE on-call rota (x8)
│   └── Head of Security ── Security Engineers (x4)
├── Chief Customer Officer
│   ├── Support Director ─┬─ L1 Support (x20)
│   │                   ├─ L2 Support (x8)
│   │                   └─ Customer Success Managers (x6)
│   └── Solutions Engineers (x4)
├── CFO ── Finance, Billing Operations, Revenue Operations
├── CHRO ── HRD, Talent, People Operations
└── General Counsel ── Legal, Compliance (SOC 2, data protection)
```

**Ticket flows**

```text
Customer ─▶ L1 ─▶ L2 ─▶ Engineering Manager ─▶ Senior Engineer ─▶ fix ─▶ release     incident, 4 tiers
Customer ─"same bug, 40 customers"─▶ Problem record owned by Engineering Manager      problem
Engineer ─"risky migration"──▶ Change Advisory Board (CTO, Head of SRE, Security)     change
SRE ─"page at 3 a.m."────────▶ on-call SRE ─▶ Senior Engineer on-call ─▶ CTO         major incident
Customer ─"data deletion request"─▶ Legal ─▶ Security ─▶ Support                      compliance
Support ─"refund, Rp 50 jt"──▶ Support Director ─▶ CFO                                finance exception
```

- Three kinds are different objects with links, not one list: **incident** (one customer), **problem** (the cause), **change** (the fix that is risky).
- On-call is a schedule, not a person: the owner of a major incident changes every shift.

**In tumaata**

- Scope: tenant, one legal entity. Customers are parties with the customer role, so a customer ticket's requester is a party and an internal ticket's requester is a user account: two identities. Helpdesk supports the second one only.
- Roles: one Support role with L1 and L2 queues expressed as scoped grants on the queue, not as two roles. Helpdesk has one queue, ordered by due time, that can be read for one tier. Grants limit it to a legal entity, not to a tier.
- This is the one chart where tumaata would also be the ticketing product's host, and the product's own customers would be tenants of tumaata. That is a different scale question: ticket volume and search load (`docs/architecture/search-architecture.md`: bounded top-k, tenant scope).
- Built: an incident groups many tickets, and resolving it resolves the open ones. SLA clocks count service time and pause on a question to the requester (ADR-0198). Without targets of its own, a company resolves in 1, 2, 5, or 10 working days by priority. Gaps: on-call schedules, targets per customer contract, and problem and change records.

**Odoo and SAP.** Odoo Helpdesk is a separate app. For SAP the parity plan lists helpdesk among the "various LoB clouds", not the core.

**Design hooks**

- The owner of a ticket changes by tier and by shift. Does the screen show "who has it now" and "who had it", and is that the same view?
- A problem record collects incidents. The link must be visible from both sides.
- A major incident needs a different screen: one place, one timeline, everyone watching.

### C7. Professional services firm, 350 people

Scenario: an engineering consultancy that sells projects. One legal entity, three offices. Revenue, cost, and people are organized by project, not by department.

```text
Managing Partner (Direktur Utama)
├── Partner, Infrastructure ─┬─ Project Director A ── Project Manager ── Engineers, Drafters
│                            └─ Project Director B ── Project Manager ── ...
├── Partner, Energy ── Project Directors (x3)
├── Director of Practice (quality, methods) ── Senior Engineers (principal level)
├── Director of Finance ── Project Accounting, Billing, Tax
├── HRD ── Resourcing (assigns people to projects), Recruiting
└── IT ── Service Desk, Senior Engineer (internal tools)
```

**Ticket flows**

```text
Engineer ─"need a licence for project X"──▶ Project Manager ─▶ Project Director   purchase, charged to project
Project Manager ─"extra 200 hours"────────▶ Project Director ─▶ Partner           change order
Engineer ─"expense claim, travel"──────────▶ Project Manager ─▶ Finance            expense
Resourcing ─"move an engineer"─────────────▶ both Project Managers agree           staffing
Client ─"scope change"───────────────────▶ Project Manager ─▶ Project Director ─▶ Finance (invoice)
Project Manager ─"timesheet incomplete"────▶ Engineer ─▶ Project Manager           reminder
```

- Almost every ticket carries a project. The project decides who approves and which budget pays.
- Staffing is a ticket that two managers must agree on, and neither is above the other.

**In tumaata**

- Scope: `[PRJ]` is a named grant scope that is not built. A Project Manager would hold approval capabilities on the projects they manage, and nothing else.
- Cost center `[CC]` and project would be dimensions on journal lines (parity plan: analytic dimensions later). Projects, timesheets, and service billing are a later module.
- Approvals: a change order is amount-based and project-based at once. A policy step chooses by amount, and the only resolver is the requester's direct manager, so "the director of this project" cannot be named yet.
- Gap: there is no project module, so every project ticket here is hypothetical. Projects and timesheets have an accepted first scope and are first in the release order (ADR-0135), waiting for a pilot.

**Odoo and SAP.** Odoo Project and Timesheets; SAP PS and CATS. Both are later in the parity plan.

**Design hooks**

- The main screen of a manager is a project, not an inbox. Do tickets live inside the project?
- A person works on several projects. Their own view groups by project or by date?
- A project closes: what happens to its open tickets and its approvers?

### C8. Holding with four subsidiaries, 1,500 people

Scenario: a family holding that owns four operating companies in Indonesia, each its own legal entity. The holding runs finance, legal, HR policy, and IT as shared services.

```text
Komisaris Utama
└── Board of Directors (Direksi Holding)
    ├── Direktur Utama Holding
    │   ├── Corporate Finance ── Group Controller, Treasury, Tax
    │   ├── Corporate Legal ── Legal Counsel, Compliance
    │   ├── Corporate HR ── Head of HRD, Compensation, Talent
    │   └── Corporate IT ── CIO, Shared Service Desk, Senior Engineers (ERP, data, security)
    ├── PT Alpha Distribusi  ── Direktur, Finance, Sales, Warehouse
    ├── PT Beta Manufaktur   ── Direktur, Plants, Finance, HRD
    ├── PT Gamma Retail      ── Direktur, Branches, Finance, HRD
    └── PT Delta Properti    ── Direktur, Projects, Finance
```

**Ticket flows**

```text
Subsidiary Finance ─"intercompany invoice"──────▶ counterpart Finance ─▶ Group Controller   intercompany
Subsidiary HRD ─"hire a director"──────────────▶ Corporate HR ─▶ Direktur Utama Holding    HR
Any subsidiary ─"new user in ERP"───────────▶ Shared Service Desk ─▶ Subsidiary admin    access
Subsidiary Direktur ─"loan above Rp 5 miliar"───▶ Corporate Finance ─▶ Board                finance
Corporate Legal ─"contract template change"─────▶ all subsidiaries' Legal contacts          legal
Shared Service Desk ─"ERP incident"─────────────▶ Corporate IT Senior Engineer              incident
```

- A ticket often has two legal entities: the one that raises and the one that owns the answer.
- The holding sees every subsidiary but does not do their work. Visibility is wide, action is narrow.

**In tumaata**

- Scope: one tenant with a legal entity for each company, or one tenant per company. In one tenant, a group unit above the entities gives group figures in one currency (ADR-0130). A unit is for reading only: every command still names one legal entity.
- Grants: the Group Controller holds read capabilities on all four entities and approval on none. A subsidiary's finance staff hold post capabilities on their own entity only.
- Intercompany: an invoice between two subsidiaries is two documents in two entities, and linking them is open (decision D11). Group reads eliminate intercompany net sales, receivables, and payables, and show any mismatch (ADR-0139). Profit and loss and balance sheet lines are not eliminated.
- Gap: a grant cannot name the group. "All four" is four grants or one tenant-wide grant.

**Odoo and SAP.** Odoo multi-company with inter-company rules; SAP company codes with Intercompany and Group Reporting. The parity plan lists intercompany as later and consolidation as not planned.

**Design hooks**

- A holding user switches between entities all day. Switch, or see all at once with an entity column?
- The corporate team reads across, the subsidiary writes within. Two different shells?
- An intercompany ticket belongs to two entities. Which inbox shows it?

### C9. Conglomerate, 8,000 people, 18 legal entities

Scenario: a conglomerate in four industries (manufacturing, retail, property, energy), each a business unit with several legal entities, a shared service center, and a board with committees.

```text
Komisaris Utama ── Board of Commissioners
├── Audit Committee ── Internal Audit
├── Risk and Compliance Committee
└── Nomination and Remuneration Committee
Group CEO
├── Group CFO ── Group Finance, Treasury, Tax, Investor Relations
├── Group COO
│   ├── BU Manufacturing ─ CEO BU ─ 5 legal entities ─ plants, sales, finance
│   ├── BU Retail        ─ CEO BU ─ 6 legal entities ─ regions, branches
│   ├── BU Property      ─ CEO BU ─ 4 legal entities ─ projects
│   └── BU Energy        ─ CEO BU ─ 3 legal entities ─ sites
├── Group CHRO ── HRD Group, HRD per BU, Learning
├── Group CIO ── Shared Service Center (finance ops, procurement ops, IT ops, HR ops)
│                └── Service Desk (T1), Application Support (T2), Architects, Senior Engineers (T3)
└── Group General Counsel
```

The Shared Service Center works for all 18 entities but only operates; every decision above it climbs to a BU or group owner, and only the largest reach the Board.

**Ticket flows**

```text
Employee ─▶ Service Desk (T1) ─▶ Application Support (T2) ─▶ Senior Engineer (T3)    incident
Entity Finance ─▶ SSC Finance Ops ─▶ Entity Finance Manager ─▶ Group Controller       finance ops request
Entity Buyer ─"PO Rp 2 miliar"──▶ SSC Procurement ─▶ BU CFO ─▶ Group CFO ─▶ Board      approval, 4 levels
BU Manufacturing ─"new plant"───▶ Group COO ─▶ Group CEO ─▶ Board                       investment
Internal Audit ─"finding"───────▶ Entity Director ─▶ Audit Committee                    audit finding
Group HRD ─"policy change"──────▶ all BU HRD ─▶ entity HRD                              HR, broadcast
```

- Approval chains reach four levels and depend on amount, BU, and entity at once.
- The shared service center is a team that works for 18 entities: its queue is scoped to many entities, and its people may act in each one.

**In tumaata**

- Scope: 18 legal entities in one tenant, or one tenant per BU for isolation. Group and business unit exist as units above the legal entities, for reading. They cannot limit a grant or carry an approval.
- Grants: an SSC clerk needs grants on 18 entities. Given to a team, those are 18 grants once, and a new clerk only joins the team. A unit grant that means "every entity under this BU" is the intended next form and is not built.
- SoD: the SSC clerk who posts must not be the one who approves in the same entity.
- Approvals: a four-step chain with delegation is built for purchase orders. Each approver needs the capability in the document's legal entity or tenant-wide, so choosing "the CFO of this BU" by rule is still a gap.
- Gap: the board and audit committee approve outside the ERP. The governance extension keeps the record of a board decision (ADR-0134), over HTTP and without a screen.

**Odoo and SAP.** The parity plan maps this to Odoo multi-company and SAP company codes, profit centers, and flexible workflow. It scopes tumaata to the SME first and lists consolidation as not planned.

**Design hooks**

- A person with 18 grants needs "act as entity X" visible all the time, or they will post to the wrong entity.
- A four-level approval needs a screen that shows the chain, the current step, and who is next.
- The board is a user class with a tiny number of very high-stakes actions. Design for rarity.

### C10. Regional group, six countries in Southeast Asia, 5,000 people

Scenario: a company headquartered in Jakarta with legal entities in Indonesia, Malaysia, Singapore, Thailand, Vietnam, and the Philippines. A regional headquarters and a shared service center. Local law differs per country: tax, language, currency, working days.

```text
Group CEO (Jakarta)
├── Regional CFO ── Regional Finance ── Country Finance Controller (x6)
├── Regional COO ── Country Managing Director (x6) ── Country functions (sales, ops, HR)
├── Regional CHRO ── Regional HRD ── Country HRD (x6)
├── Regional CIO
│   ├── Shared Service Desk (Jakarta, hours 06:00 to 22:00 SGT)
│   ├── Regional Application Support
│   └── Senior Engineers (regional ERP team, localization engineers per country)
└── Regional Legal and Compliance ── Country counsel (x6)
```

**Ticket flows**

```text
Country employee ─▶ Shared Service Desk (English or local language) ─▶ Country IT partner   access, device
Country Finance ─"VAT filing question"─▶ Country Tax ─▶ Regional Tax ─▶ external advisor      tax
Country MD ─"hire above band"─▶ Country HRD ─▶ Regional CHRO                                  HR
Country Procurement ─"PO in MYR"─▶ Country Finance ─▶ Regional CFO (above USD threshold)      approval
Regional Application Support ─"e-invoice rejected in Vietnam"─▶ localization engineer         incident
```

- Each ticket has a country, a language, a currency, and a legal basis.
- The approval threshold is in one currency and the document is in another.

**In tumaata**

- Scope: a legal entity per country. Currency and fiscal rules are per legal entity (`accounting` owns base currency and precision). Localization is outside the primitive core: `localization_id` is the Indonesian one, and each other country is another localization module.
- Timezone: a tenant default and a branch override exist; the warehouse override is decided and not stored yet. Helpdesk clocks use the service hours each legal entity publishes, with its own time zone, weekdays, and holidays.
- Multi-currency posting and revaluation are post-pilot. Exchange rates entered by hand exist for group reads only. An approval threshold is a plain amount without a currency, so a threshold across currencies needs multi-currency first.
- Language: each user chooses Indonesian or English for the interface, as decided in ADR-0144. Text that people write, such as a ticket, stays as entered. The other languages of this chart are not planned.
- Gap: five of the six localizations do not exist.

**Odoo and SAP.** The parity plan names Odoo's `l10n_*` localizations as the comparison. tumaata starts with Indonesia only.

**Design hooks**

- The same ticket is read by people in three languages. What is translated, and what stays as the author wrote it?
- The Service Desk hours do not cover all six timezones. Does the ticket show "next person online"?
- A threshold in USD, an amount in VND: show both, and show the rate and date used.

### C11. Global matrix multinational, 60,000 people

Scenario: a company in 60 countries, organized as a matrix. Every person has a function (finance, engineering, sales), a business line, and a country. Reporting lines cross, and approvals follow whichever line owns the decision.

```text
Group CEO ── Executive Committee
├── Functions                           ├── Business Lines                 ├── Regions
│   ├── CFO                             │   ├── Line A (industrial)        │   ├── Americas
│   ├── CHRO                            │   ├── Line B (consumer)          │   ├── EMEA
│   ├── CIO                             │   └── Line C (services)          │   └── APAC
│   ├── CTO                             │                                  │
│   ├── General Counsel                 │                                  │
│   └── Chief Risk Officer              │                                  │
└── Each person:  solid line to a function  +  dotted line to a business line  +  home in a country

Example:  Senior Engineer (Line A, Germany)
          solid  ─▶ Head of Engineering Line A      (work, promotion)
          dotted ─▶ CTO function                    (standards, architecture)
          home   ─▶ Country Manager Germany         (employment, local law)
```

**Ticket flows**

```text
Engineer (Germany) ─"need a prod database"─▶ Line A Engineering ─▶ CIO function (security) ─▶ DBA team   access
Country Finance ─"close the month"─▶ Regional Controller ─▶ Group Consolidation                          finance
Business Line CFO ─"capex Rp 50 miliar"─▶ Line CEO ─▶ Group CFO ─▶ Executive Committee ─▶ Board          approval
Employee ─"works council question"─▶ Country HRD ─▶ Regional CHRO ─▶ Group Employment Law                HR, local law
Anyone ─"suspected data breach"─▶ Security Operations ─▶ Chief Risk Officer ─▶ General Counsel ─▶ regulators  security
```

- A single approval can have three valid approvers (function, line, country). The rule that picks one is part of the policy, and it differs per ticket kind.
- Regulation is per country, so who may see a ticket depends on where the person who raised it works, not only on who they report to.

**In tumaata**

- Scope: a matrix needs at least three independent dimensions on one person. The model names department, cost center, project, and hierarchy subtree, which together could express function, line, and country, but a grant carries one scope, and only tenant and legal entity are built. The organization-unit tree allows one parent, so it cannot hold a matrix either.
- Tenancy: one tenant for 60 countries, or one per region for data residency. The architecture isolates by tenant and by legal entity; residency by region is a deployment question, not a scope.
- Approvals: this is the hardest case. Steps, delegation, and SoD are built, and a resolver can follow the solid line to the direct manager. No resolver combines a function, a line, and a country.
- Scale: the target designs for workload isolation, an analytic plane, and an entity runtime are inactive in the architecture documents and would be the first things this customer asks about. The charts are input for that evidence, not a reason to activate them.
- Consolidation: group figures are a management read, not a statutory consolidation, which is not planned. A customer of this size keeps its consolidation system.

**Odoo and SAP.** The parity plan lists company codes, profit centers, flexible workflow, and Group Reporting as the SAP side of these needs. It does not target this size.

**Design hooks**

- A person has three bosses. Which one does "my manager" mean on each screen?
- The matrix produces ties: two valid approvers disagree. Does the screen show both and the rule that decides?
- A global user navigates by country, line, and function. One of the three must be the default.

### C12. Franchise and dealer network, 300 own staff, 1,200 partner sites

Scenario: a company that sells through franchisees and dealers. Few employees, many outside parties that use the system and are not employees.

```text
Direktur Utama
├── Head of Network ── Area Managers (x12) ── Franchise Business Consultants
├── Head of Supply ── Distribution Centers (x4), Logistics
├── Head of Brand ── Marketing, Training
├── Finance ── Franchise Accounting (royalties), Credit Control
├── HRD (own staff only)
└── IT ── Partner Support Desk, Senior Engineer (partner portal, integrations)

Outside the company
├── Franchisee A ── Owner, Store Managers (x6), Staff (x40)
├── Franchisee B ── ...
├── Dealer C ── Owner, Sales (x4)
└── Extension Partner (logistics app) ── service principal
```

**Ticket flows**

```text
Franchise Store Manager ─"stock out"──────▶ Area Manager ─▶ Distribution Center                 order
Franchise Owner ─"royalty invoice is wrong"─▶ Franchise Accounting ─▶ Credit Control             dispute
Franchisee ─"change store layout"───────▶ Franchise Business Consultant ─▶ Head of Brand       change
Dealer ─"warranty claim"──────────────▶ Partner Support Desk ─▶ Head of Supply                claim
Partner app ─"shipment status"────────▶ service principal ─▶ Distribution Center              automated
```

- Most requesters are not employees and have no account in the company's HR. They are parties with the partner or customer role.
- A partner sees only its own tickets and its own data. Nothing else may leak.

**In tumaata**

- Scope: a franchisee is a party; if it has its own legal identity it can be a legal entity of the tenant or only a party with a relationship to the company's entity. Party relationships are scoped records that do not grant authorization by themselves.
- Grants: a store manager of a franchisee would hold capabilities scoped to their own records `[REC]` or their own branch `[BR]`; neither scope is built. The partner is a different kind of user from an employee.
- Extensions: the partner app is exactly what `extensions/` and service principals are for. It holds machine capabilities and no administrator rights.
- Gap: a partner portal is a different product surface from the employee application. Its design is accepted (ADR-0133) and not built: a partner sees only its own party's data, and a warranty claim or royalty dispute becomes a helpdesk ticket.

**Odoo and SAP.** The parity plan does not cover partner portals, so no comparison is drawn.

**Design hooks**

- Two applications or one with two modes? A partner must never see employee navigation.
- A franchisee's tickets must be quick to raise and plain to read, because the user is a shop owner.
- Automated tickets from a partner app arrive in volume. How are they separated from human ones?

### C13. Listed company with three lines of defense, 12,000 people

Scenario: a company listed on an exchange. The board has committees, internal audit reports to the board, and compliance is a standing function. The structure exists to show control.

```text
Shareholders
└── Board of Commissioners (Dewan Komisaris)
    ├── Audit Committee ──────── Internal Audit (3rd line)
    ├── Risk Committee ───────── Chief Risk Officer (2nd line)
    ├── Nomination and Remuneration Committee
    └── Corporate Secretary
Board of Directors (Direksi)
└── Direktur Utama
    ├── Direktur Keuangan ── Finance, Treasury, Tax, Investor Relations      (1st line)
    ├── Direktur Operasi ── Business units, Plants, Supply Chain             (1st line)
    ├── Direktur SDM ── HRD, Learning, Employee Relations                    (1st line)
    ├── Direktur TI ── CIO, Security, Senior Engineers                       (1st line)
    ├── Chief Compliance Officer ── Compliance, Legal                        (2nd line)
    └── Chief Risk Officer ── Enterprise Risk, Information Security Risk     (2nd line)
Internal Audit ── reports to the Audit Committee, not to the Direktur Utama    (3rd line)
```

Here oversight is the structure itself: the commissioners and their committees act rarely, on records owned by the second and third lines.

**Ticket flows**

```text
Internal Audit ─"finding: no second approver on journals"─▶ Direktur Keuangan ─▶ Audit Committee   audit finding
Employee ─"whistleblower report"─▶ Compliance (anonymous) ─▶ Audit Committee                        compliance
Finance ─"manual journal"─▶ second person ─▶ Finance Manager                                        SoD approval
IT ─"privileged access for 4 hours"─▶ Security ─▶ system owner ─▶ auto-revoked                      access, time-boxed
Risk ─"new risk accepted"─▶ Risk Committee                                                          risk acceptance
Corporate Secretary ─"related party transaction"─▶ Audit Committee ─▶ disclosure                    governance
```

- Evidence matters more than speed: who did what, who approved, with which authority, on which date, and that nobody did both.
- Some tickets must be invisible to the line that is being investigated.

**In tumaata**

- Scope and SoD are the core of this chart. tumaata states static and dynamic separation of duties as a policy layer, with audit and explainability as architecture sections of their own.
- Process authority: a process or a ticket does not become a superuser; delegated authority keeps the delegating person, scope, expiry, and reason.
- Time-boxed access: a role grant can carry a last day and a reason, and it ends by itself. It counts whole days in UTC, so "privileged access for 4 hours" is not covered.
- Audit trail: committed facts go through the outbox, and compensation is a new command, never a deletion. A ticket must not be edited away either.
- Gap: restricted visibility. Helpdesk already answers "not found" for another person's ticket, but anyone with the read-all capability sees every ticket. Notes that only named people may read, with a log of every read, are in the governance extension; for anyone else such a note does not exist (ADR-0134, ADR-0194). A ticket itself cannot be restricted that way.

**Odoo and SAP.** The parity plan maps approvals to Odoo Approvals and SAP flexible workflow, and places approvals and SoD in the tumaata framework as core.

**Design hooks**

- Evidence screens: one page that proves a control was followed, printable, with names and times.
- Invisible tickets: how does a user know a ticket exists that they cannot read? (Usually they do not, and the design must not leak it.)
- A time-boxed privilege needs a visible clock and a visible end.

### C14. The ticket operation itself, at global scale

Scenario: the organization that runs tickets, drawn on its own. It is the service operation of C11 and C13 seen from inside, with the same ticket moving across tiers, regions, and vendors.

```text
Head of Service Operations
├── Service Desk, follow the sun
│   ├── Americas desk (16:00 to 01:00 UTC)
│   ├── EMEA desk     (07:00 to 16:00 UTC)
│   └── APAC desk     (23:00 to 08:00 UTC)
├── Resolver groups (one queue each)
│   ├── Identity and Access        ├── Network and Infrastructure
│   ├── Business Applications      ├── End User Devices
│   └── Security Operations        └── Data and Reporting
├── Vendor management ── contracted resolver groups with their own SLA
├── Problem Management ── Problem Managers
├── Change Management ── Change Manager ── Change Advisory Board
└── Service Quality ── SLA reporting, customer satisfaction, knowledge base
```

**Ticket flows**

```text
Ticket created ─▶ Service Desk (on shift) ─▶ classify ─▶ resolver group queue ─▶ resolver
                       │                                          │
                       │                                          └─ not mine ─▶ back to desk with a reason
                       └─ duplicate? ─▶ link to the existing problem

Priority = impact x urgency            Escalation:  SLA at 75 percent ─▶ team lead
                                                     SLA breached      ─▶ duty manager
                                                     major incident     ─▶ bridge call, one owner
Handoff between desks: the ticket keeps its history, and the next desk sees the last note first.
Close: requester confirms, or the ticket closes itself after a period (and says so).
```

- Time is the main subject: shifts, SLA clocks, business calendars per country, and pauses while waiting for the requester.
- Quality is measured on the ticket history, so history must be complete and not editable.

**In tumaata**

- Scope: the resolver groups are queues scoped to entities or to the tenant. Helpdesk has one queue that can be filtered by legal entity and assignee, and a ticket is assigned to a person, not to a group. A vendor group would be a party with a partner role and a service principal or a user account of its own.
- Time: first response and resolution are two clocks in service hours. Only a question to the requester pauses the second. The moments of 50, 75, and 100 percent are computed and shown, but nobody is told at them yet (ADR-0198).
- Search and knowledge: ticket text is lexical search content; knowledge articles too. Results are candidates and the owner revalidates access.
- Notifications: the design sends them through the communication outbox, with recipient resolution and snapshots, so "who was told, and when" is evidence. Helpdesk sends none today; situations have an in-app inbox.
- Gap: most of it. Helpdesk covers create, assign, ask, raise and return a tier, hand over a shift, resolve, reopen, close, and incidents. Shift schedules, resolver groups, vendors, problem and change management, a knowledge base, and service reporting do not exist.

**Odoo and SAP.** The parity plan lists helpdesk as a separate app in Odoo and among the line of business clouds in SAP, and as a candidate for `extensions/` in tumaata.

**Design hooks**

- The desk agent works through 60 tickets an hour. Which controls are on the keyboard, and which are never one keystroke away?
- The SLA clock is the one thing everyone watches. Is it a bar, a number, a color, or a sentence?
- The same ticket is read by a requester, an agent, a manager, and an auditor. Four views of one object, or four objects?

## 5. The charts side by side

| Chart | People | Legal entities | Sites | Scopes in play | Approval depth | Ticket kinds that appear |
| --- | --- | --- | --- | --- | --- | --- |
| C1 Four-person company | 4 | 1 | 0 | `[T]` | 1 | access, device, purchase, incident |
| C2 Startup | 25 | 1 | 1 | `[T]` `[DEP]` | 1 to 2 | adds customer incident, production access |
| C3 Trading SME | 120 | 1 | 3 | `[T]` `[WH]` `[DEP]` | 2 | adds document approvals, disputes, stock exceptions |
| C4 Multi-branch retail | 600 | 1 | 46 | `[BR]` `[SUB]` `[WH]` | 2 to 3 | adds branch incidents, transfers, cash differences |
| C5 Manufacturer | 900 | 1 | 3 | `[BR]` `[WH]` `[CC]` | 2, two functions | adds quality hold, maintenance, recipe change, safety |
| C6 Software company | 400 | 1 | 2 | `[T]` queue grants | 2 to 3 | adds problem, change, major incident, compliance |
| C7 Services firm | 350 | 1 | 3 | `[PRJ]` `[CC]` | 2 by project | adds change order, staffing, expense |
| C8 Holding | 1,500 | 5 | many | `[LE]` many grants | 3 | adds intercompany, group policy |
| C9 Conglomerate | 8,000 | 18 | hundreds | `[LE]` `[SUB]` `[CC]` | 4 | adds investment, audit finding, SSC requests |
| C10 Regional group | 5,000 | 6 | dozens | `[LE]` per country | 3, by currency | adds tax, localization incident, language |
| C11 Global matrix | 60,000 | 100+ | thousands | function x line x country | 4+, resolved by rule | adds works council, breach, capex |
| C12 Franchise network | 300 + partners | 1 to many | 1,200 | `[REC]` `[BR]`, partner | 2 | adds royalty dispute, warranty claim, automated tickets |
| C13 Listed company | 12,000 | 20+ | many | `[LE]` `[REC]`, restricted | 3, with SoD | adds audit finding, whistleblower, time-boxed access |
| C14 Ticket operation | 500 | n/a | 3 desks | queues, vendors, time | n/a | the whole life of a ticket and its clock |

What tumaata has against that table, today:

| Need | Today |
| --- | --- |
| Tenant, legal entity, branch, warehouse scope | Yes as structure (scope contract in `architecture-spec-v4.md`). Grants can be limited to the tenant or one legal entity (ADR-0187) |
| Department, cost center, project, record, subtree grants | Named in the model, not built. Warehouse grants come next, then branch |
| One role plus scoped grants | Yes, to a person or a team; role variants are forbidden |
| Threshold approval per subject, SoD on self-approval | Yes, for purchase orders, supplier bill variances, and quotation discounts (`framework/modules/approvals`) |
| Multi-step and resolved approvers, delegation | Yes for steps and delegation (ADR-0128). The only resolver is the direct manager (ADR-0174) |
| Several legal entities per tenant | Yes; group and business units sit above them for reading only (ADR-0130) |
| Intercompany | Transactions later (D11). Group reads eliminate net sales, receivables, and payables (ADR-0139); statutory consolidation is not planned |
| Customers and partners as non-employee requesters | Party roles exist; the partner portal is accepted and not built (ADR-0133) |
| Employee as a party role | Yes; HR core is an extension, payroll is out of the flagship |
| Notifications as evidence | Partly: an outbox and a log of delivery attempts. No production e-mail provider, and the timeline projection is not built |
| Durable timers and SLA clocks | Partly: ticket clocks in service hours with pauses (ADR-0198), and situations that escalate in working days. No on-call |
| A ticket object | Yes, in `extensions/helpdesk` (ADR-0132), over HTTP and without a web screen |
| Situations with an owner, escalation, and follow | Yes, for overdue receivables, bill mismatches, and waiting approvals (ADR-0129) |

## 6. Prompts for brainstorming

Use these with one chart open, or with two side by side.

1. **Home screen.** For each role in the chart, what is the first thing they must see when they open the application? Is it the same list for the CEO and the Senior Engineer, filtered, or a different screen?
2. **Where am I acting.** Which scope is active (entity, branch, project, queue)? How is it shown so that nobody posts to the wrong place? Compare C4, C9, and C11.
3. **Whose is it.** For one ticket, list everyone who may see it, change it, approve it, and who must not see it. Do this for an HR ticket in C3, C13, and C14.
4. **Who is next.** Draw the approval chain of C3, C9, and C11 as one component. What does it have to show at 1 step and at 4 steps?
5. **Switching.** How does a person with several grants, or several bosses, move between them?
6. **Outsiders.** In C12 and C6 the requester is not an employee. Does the same list work, or does the outsider get a different, smaller product?
7. **Time.** Draw one SLA clock in C14. Then draw the same ticket for a requester who only wants to know "when will it be done?"
8. **Rare and heavy.** The board in C9 and C13 acts a few times a year on very large decisions. Design the screen for someone who will not remember how it works.
9. **Volume.** C4 has 40 branches raising the same incident. C14 has 60 tickets an hour per agent. What changes in the list, the filters, and the bulk actions?
10. **Language and place.** In C10 and C11 one ticket is read in three languages and across timezones. What is translated, what keeps the author's words, and how is local time shown?
11. **Walk one ticket.** Take "give an engineer access to production" through C1, C6, C9, and C13. Count the people, the approvals, and the records it leaves behind. Where does it become too heavy, and where too light?
12. **Escalate by depth.** Take one situation, "invoices held past 30 days", from AR staff to the Finance Manager to the Direktur Keuangan in C3, and from an SSC clerk to the BU CFO to the Board in C9. What does each person see, and after how long does it move up?

## 7. Gaps these charts expose

These are not decisions. Each row names what is still missing, how far tumaata has come, and where the question lives.

| Gap | Where it lives | Charts that need it |
| --- | --- | --- |
| A ticket object, queues, SLA, problem and change links | `extensions/helpdesk` has the ticket, tiers, clocks, handover, history, and incidents. Open: a web screen, team queues, targets per contract, problem and change records | C1 to C14 |
| Multi-step approvals, approver resolution, delegation | Built (ADR-0128, ADR-0174). Open: more document types that ask for approval, and resolvers beyond the direct manager | C2, C3, C5, C8 to C13 |
| A level above legal entity (group, business unit, region) | Group and business unit are built for reading (ADR-0130). Open: grants on a unit, and a region over branches | C4, C8, C9, C11 |
| Several scope dimensions on one person (matrix) | `authorization.md`, Scope: one scope per grant | C11 |
| Intercompany tickets and documents | Parity plan D11; elimination in group reads is built (ADR-0139) | C8, C9, C10 |
| Non-employee users and a partner surface | Partner portal accepted, not built (ADR-0133). Customers of C6 have no design yet | C6, C12, C14 |
| Durable timers, on-call, business calendars | Working calendars, service hours, and pauses are built (ADR-0129, ADR-0198). On-call: `docs/proposals/scope-sla-and-work.md` and `docs/architecture/durable-execution.md` | C6, C13, C14 |
| Restricted visibility for sensitive tickets | Restricted notes are built (ADR-0134, ADR-0194). Open: a restricted ticket, and object-level authorization through the relationship layer | C13 |
| Localizations beyond Indonesia | One module per country, outside the primitive core | C10, C11 |
| Manufacturing, quality, maintenance, projects, HR | Manufacturing and projects have an accepted scope and wait for a pilot (ADR-0135). Quality, maintenance, and HR are later modules or extensions | C5, C7 and every HR ticket |
| Escalation of an unowned situation from staff to flow owner to oversight on a clock | Built in `situations` (ADR-0129): the flow owner after 1 or 2 working days, the supervisor 2 working days later. Open: more situation types, a level above the supervisor, and an e-mail provider | C3, C5, C9, C13, C14 |
| Following a flow to watch it, without the power to act in it | Built in `situations` (ADR-0129): following a flow or one subject is read-only and grants no right to act | C8, C9, C11, C13 |

Before any of these turns into a module, it needs a named user who needs it, which is the rule in `AGENTS.md` (Framework and ERP): extract, do not speculate. These charts are for choosing which named user to ask first.

## 8. From these charts to the tumaata home screen

Every role in the charts falls into one of three depths, and the depth decides what the home screen shows first. This is the model behind the S7 shell on the design canvas ([mockups](./tumaata/README.md), S7). In tumaata the home is to be derived from a person's capabilities and the flows they follow, not from a stored role (ADR-0147); today it is one fixed layout.

| Depth | Who, in these charts | Home screen shows first |
| --- | --- | --- |
| Operate | C3 AR, AP, and warehouse staff; C9 SSC clerks; C14 T1 agents | Needs action, each row with the rule that routed it; situations in their own scope |
| Own a flow | C3 Finance Manager and Direktur Keuangan; C5 Plant Manager; C9 BU CFO; C14 team lead | Approvals above staff limits, the team queue with SLA, situations escalated from staff |
| Oversee | C9 Group CEO and Board; C13 Audit Committee | Insights across flows, high-severity situations only, the few large decisions |

- Following a flow is separate from acting in it: a director can follow the finance flows to watch them, while actions stay with the flow owner.
- Escalation moves the same object up a depth on a clock; it does not produce a separate report for the boss.
- In C1 and C2 one person holds all three depths, so the screen switches by hat, not by person.
