# Proposal: Backend Data for the Remaining Mockup Screens

> **Status:** Proposal. The owner decided E3, E5, numbering, and the approval threshold on
> 2026-11-25 (see [Decisions](#decisions-2026-11-25)). What each mockup still lacks is in the
> [gap register](#gap-register-2026-12-23).
> **Related:**
> [`../design/tumaata/README.md`](../design/tumaata/README.md) ·
> [`../decisions/0127-adopt-the-kontainer-visual-language.md`](../decisions/archive/0127-adopt-the-kontainer-visual-language.md) ·
> [`../decisions/0095-adopt-gapless-document-numbering.md`](../decisions/0095-adopt-gapless-document-numbering.md) ·
> [`../architecture/search-architecture.md`](../architecture/search-architecture.md) ·
> [`./erp-chains-next-steps.md`](./erp-chains-next-steps.md) ·
> [`./scope-sla-and-work.md`](./scope-sla-and-work.md) (scope, branch lines, SLA, and work ownership)

The Dermaga and the document chain are built from data the API already serves. Three screens are
not, and each one needs a decision before code, because it defines what the product means by a word.
This page states the smallest backend that makes each screen real, and the decisions taken.

## E3 Yard: documents per stage

**What exists.** Quotations have the statuses `draft`, `sent`, `accepted`, `rejected`, `expired`;
sales orders `draft`, `confirmed`, `cancelled`. A delivery is a record, not a state. Billing
documents carry an open amount, and payments an unallocated amount. There is no "ready to ship"
state, and no list in the browser contracts counts documents by stage.

**Stages for Order-to-Cash**, each derivable from those facts without a new state:

| Stage     | A document is here when                          |
| --------- | ------------------------------------------------ |
| Quotation | Quotation `sent` or `accepted`, with no order    |
| Order     | Order `confirmed`, nothing delivered             |
| Delivered | Delivered, not fully invoiced                    |
| Invoiced  | A customer invoice has an open amount above zero |
| Paid      | A customer invoice has an open amount of zero    |

**Stages for Procure-to-Pay**, from the same kind of facts:

| Stage    | A document is here when                       |
| -------- | --------------------------------------------- |
| Ordered  | Purchase order `confirmed`, nothing received  |
| Received | Received, not fully billed                    |
| Billed   | A supplier bill has an open amount above zero |
| Paid     | A supplier bill has an open amount of zero    |

The mockup's "Siap Kirim" has no source and is dropped, not simulated.

**Backend.** A count and the oldest document date per stage, read by SQL in the module that owns the
document (sales, billing, procurement), and joined in the documents module as one read, `GET
/documents/pipeline?legalEntityId=`. It is read-only, authorized like the chain, and returns counts,
the oldest date, and the value per currency: before tax until something is invoiced, then with tax.
The documents behind one stage are `GET /documents/pipeline/receivable/:stage` and `/payable/:stage`.
Counting through the chain per order would be N+1 and is rejected.

**Decided (2026-11-25):** the stages above (K2). Age counts from the document date, not from
entering the stage. The first version is one legal entity: a branch exists only as a party's branch
and as an authorization scope kind, and no group or branch hierarchy over documents was found, so
the mockup's zoom from group to entity to branch is not built.

**Situations (gaps G-08 to G-10, ADR-0129).** The `situations` module lists what needs a person:
an open situation per subject for a receivable past due (Settlement), a supplier bill that differs
from what was received (Billing), an approval pending past 2 working days (Approvals), a ticket at 50%, 75%,
or 100% of its promise (Helpdesk), and, for the whole tenant, an ending duty exception or an access review
that is due or unanswered (Authorization, ADR-0202). `detect`
opens, updates, and resolves them idempotently; `advanceEscalations` raises an untaken one to the
flow owner after 2 working days (1 when high) and to the supervisor 2 later, over a per-legal-entity
working calendar. Escalation notifies and never assigns. Following a flow or a subject is read-only
and feeds an in-app inbox; `assign` takes up to 100 situations to one flow owner, all or nothing,
and refuses one that someone else owns unless the request sets `reassign`.
A separate process (`pnpm run situations-worker`) runs them as jobs on the job table (ADR-0129): one
detector job per type and legal entity per window, which schedules its next window, and one escalation
job per step of a situation, scheduled at its working-day due time. It runs as a service account
(`SITUATIONS_SWEEP_USER_ID`) that holds the detect capability and `sales.quotation.decide`, because the
same process also expires quotations (`SAL-QUOT-2`), for every legal entity with accounting
configured or those in `SITUATIONS_LEGAL_ENTITY_IDS`. E-mail is queued
and recorded but not sent until a deployment adds a provider and a worker (ADR-0141).

**KPI read (gap G-04).** `GET /insights/kpis?legalEntityId=&period=YYYY-MM` returns six figures
beside the same figure for the previous month, joined by the `insights` module (read-only, no data
of its own) from reads in the owning modules, each authorized by its owner: net sales (Billing,
invoice less credit note subtotals by document date), receivables and payables past due
(Settlement aging at the last day), cash and inventory value (ledger balance of the `cash` and
`inventory` posting roles, Accounting), and confirmed orders still to deliver (Sales, count and
value at order prices). An owner that denies the caller leaves its figure `denied` and a legal
entity without the posting rule leaves it `unavailable`; neither shows as zero, and a caller denied
by every owner is told so. A cancelled order is in neither undelivered
figure, also when it was cancelled after the previous month-end: L1 compares without cancelled
orders. Known gap: there is no scope narrower than the tenant capability and the legal entity filter. `currency` is the entity's base currency, or null when the caller may not read legal
entities in Accounting. `GET /insights/kpis/:kpi?legalEntityId=&period=` opens one KPI: its last six
months and the five largest documents behind it, with number, party, date, days overdue, and the
part the figure counts. Cash and inventory value are ledger balances, so they list no documents.

**Groups and consolidation (gap G-11, ADR-0130).** `party` owns a strict tree of organization units
above legal entities (a root group with a currency, units under it, a legal entity in at most one
unit); a unit only selects legal entities for reads and commands still name one entity. Accounting
owns a hand-entered exchange-rate table (the latest rate on or before the day). `GET
/insights/kpis?unitId=&period=` (also `/insights/group/kpis`; exactly one of `legalEntityId` and `unitId`)
and `GET /insights/group/statements?unitId=&from=&to=` return,
for every entity at or under the unit, its name, its figures, its rate, and the figures in the group currency,
plus the totals and which totals leave an entity out. The KPIs also return the totals after intercompany
net sales and overdue receivables and payables are eliminated, the lines behind that with any
difference, and per figure whether it was eliminated (ADR-0139); the statements are not eliminated and
say so. Each entity is read with the same owners and capabilities as a single-entity read; one
that is denied or has no rate is marked with the reason, never counted as zero. The statements split
expenses into cost of goods sold (the account of that posting role) and operating expenses, and give
gross profit. Units are managed over `GET/POST /org-units`, `POST /org-units/:id/move`, and `POST
/org-units/:id/legal-entities`; rates over `PUT/GET /accounting/exchange-rates` (the same capabilities as
the service commands). Not built: a translation adjustment.

**Lots and serials (gap G-18, ADR-0131).** An item is `none`, `lot`, or `serial` tracked, set when it is
registered and locked once it has stock or a movement. Valued receipts, deliveries, and purchase
returns of a tracked item carry a lot (code, quantity, optional expiry) or exactly as many distinct
serials as units, and Inventory validates and stores them; valuation stays moving average.
`GET /documents/serial?serial=` returns, for each item with that serial, its state, the delivery that
issued it, and the customer (marked `denied` when Sales would not show it). The opening load takes the lots or serials of a tracked line (a retry must name the same ones), and
`PUT /inventory/items/:id/tracking` sets an item's mode. Transfers of tracked items name their lots or serials
and move at confirm, and adjustments and counts name them too (ADR-0137). Reservations may hold named
lots or serials, and an expired lot is refused at delivery and reservation (ADR-0140).

## E5 Cari: search over objects

**What exists.** Search is owner-local only: `ListItemsInput`, `ListPartiesInput`, and the tenant
membership list take a `search` text filter, and no full-text index, trigram index, or search across
object types was found in `db`, `erp`, or `framework`. The architecture allows two routes.

- **Exact lookup by document number** (for example `SO/2026/00412` or `INV/2026/00093`, the
  ADR-0095 format): owner-local queries joined by the documents module, fully authoritative, no
  projection. This covers "find this object". Every owning module needs a lookup by number; adding
  it is the work, and it needs the numbers that sales orders, purchase orders, and quotations did
  not carry before K1.
- **Ranked or name search** (party names, product text): a cross-domain projection rebuilt from
  committed events, as `search-architecture.md` requires, with its own ADR, rebuild path, and
  tenant-scoped bounded queries. Build it only when exact lookup is shown not to be enough.

Results are candidates; opening one is re-authorized by its owner. The palette (Ctrl+K) is the
screen and takes no new data beyond this.

**Decided (2026-11-25):** exact lookup by number first, with no projection (K3). A result is a
candidate `{type, id, number, legalEntityId}`.

## E6 Tutup hari: closing the day

**What exists.** `GET /approvals/my-day` and `GET /situations?ownerId=&status=open` serve the recap.
The backend has no day-closing concept, and period closing is a different thing (closing a period
lists its blocking items).

**Decided since:** the board is now a recap of one person's day (ADR-0161), which locks nothing. A
posting cut-off is separate; [day close](./day-close.md) holds the owner's decisions on it.

## Gap register (2026-12-23)

What the mockup boards need from the backend that the code did not have when they were compared on
2026-12-23. A gap is **built**, **decided** (the rule is set, the code is missing), or **owner**
(someone must decide first; the question is stated). The owner answered most questions on 2026-12-24; the
sources are in the [ERP comparison](../architecture/reference/owner-decisions-erp-comparison.md). The "Status backend" markers of the home, insight, and shape
boards match this list since 2026-12-24. The work boards (E2 to E28) have markers since 2026-12-31; each was
checked against the routes on that day, and [what is still missing](#work-boards-2026-12-31) is below.

Markers that were already built when compared: G-01 to G-03, G-06 to G-11, G-13, G-18, B-07
(approval policies over HTTP), B-23 (a ticket's creation time), the boards E14 and E15, and
intercompany elimination (ADR-0139).

### Documents behind work (L2, L3, L6, L7)

`POST /documents/references` takes up to 100 `{type, id}` and answers each in the same order:
`shown` with the number, state, party, amount, currency, and date; `denied` when the owner refuses
the caller; `missing` for an id the caller's tenant does not have; or `unsupported` for a type no
owner here answers for. An `approvals.request` stands for the document it is about, and
`billing.supplier_bill_variance` for the bill. Each owner answers once per type, so a list of 100
rows costs a handful of queries. `amount` is the document's total; what an approval asks for is on
the request. A party name needs Party's read capability and a currency
Accounting's; without them the field is null and `party` says `denied`.

| Gap  | Board | What it needs                                         | State                           |
| ---- | ----- | ----------------------------------------------------- | ------------------------------- |
| B-04 | L2    | Number and party of the document an approval is about | built                           |
| B-05 | L2    | Currency of the amount to approve                     | built                           |
| B-08 | L3    | Number, party, and amount of a situation's subject    | built                           |
| B-09 | L7    | Type of situation and its document in an inbox item   | built (`GET /situations/inbox`) |
| B-22 | L6    | Number of the document a ticket is about              | built                           |

### Insights (L1, L4)

| Gap  | Board | What it needs                                            | State                                                                                                                                                              |
| ---- | ----- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| B-01 | L1    | Currency of the KPI figures of one legal entity          | built: `currency`                                                                                                                                                  |
| B-02 | L1    | Undelivered orders a month ago, without cancelled orders | built: a cancelled order is in neither figure                                                                                                                      |
| B-03 | L1    | Six-month trend and the five largest documents of a KPI  | built: `GET /insights/kpis/:kpi`                                                                                                                                   |
| B-03 | L1    | A target per KPI                                         | decided, not built: entered by hand per figure, legal entity, and month, in versions ([ADR-0201](../decisions/0201-version-targets-and-recheck-before-sending.md)) |
| B-12 | L4    | Legal entity names in the group figures                  | built: `name`                                                                                                                                                      |
| B-13 | L4    | Why an entity is unavailable or left out                 | built: `reason`                                                                                                                                                    |
| B-14 | L4    | Profit and loss lines per entity in the group statements | built: cost of goods sold and gross profit                                                                                                                         |

### People (L2, L3, L7, L6)

| Gap  | Board | What it needs                                       | State                                                                                                                                                 |
| ---- | ----- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| B-06 | L2    | People a delegation may name                        | built: `GET /approvals/delegates?capability=`                                                                                                         |
| B-11 | L3    | People a situation may be assigned to               | built: `GET /situations/assignees`                                                                                                                    |
| B-19 | L6    | Agents and categories of a ticket                   | built: `GET /helpdesk/agents`, `/helpdesk/categories`                                                                                                 |
|      | L7    | Names of recipients and deciders, and waiting count | built: `POST /user-accounts/names`, `waitingCount`                                                                                                    |
|      | L7    | A person's own e-mail preference                    | decided, not built: per kind of message, unless the company requires it ([ADR-0201](../decisions/0201-version-targets-and-recheck-before-sending.md)) |
| B-11 | L3    | When detection last ran and runs next               | built: `GET /situations/detection-times?legalEntityId=`                                                                                               |
|      | all   | A person's display name                             | built: `PUT /user-accounts/me/display-name`                                                                                                           |

A person sets their own display name; without one, screens show the e-mail address. `POST /user-accounts/names` turns up to
100 ids into names for a holder of `identity.directory.read`; an id outside the tenant is left out. The
pick lists return ids, except delegates, which come by name because the caller searches in them.

### Stock (L5, L8)

| Gap  | Board | What it needs                                      | State                                                                                                                                                                                                                 |
| ---- | ----- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B-15 | L5    | Item and warehouse names in the serial trace       | built: `GET /documents/serial`                                                                                                                                                                                        |
| B-16 | L8    | Changing how an item is tracked while it has stock | built: `POST /inventory/items/:id/identity-assignments` gives the counted stock its lots or serials ([ADR-0196](../decisions/0196-give-stock-on-hand-an-identity.md))                                                 |
| B-17 | L8    | Receipt number in the reply of a receipt           | already built: `number` in `POST /procurement/purchase-orders/:id/valued-receipts`, the route that takes lots and serials. `POST /inventory/receipts` makes no document and refuses tracked items; L8 names the first |
|      | L8    | Lots with their expiry, stock, and reservations    | built: `GET /inventory/lots?expiry=expired\|expiring`                                                                                                                                                                 |

### Helpdesk (L6)

| Gap  | Board | What it needs                                  | State                                                                                                                                                                                                      |
| ---- | ----- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B-18 | L6    | List of incidents                              | built: `GET /helpdesk/incidents`                                                                                                                                                                           |
| B-24 | L6    | A response and a resolution clock, and a pause | built: `/helpdesk/tickets/:id/clocks`, `…/ask`, and `/helpdesk/legal-entities/:id/targets` ([ADR-0198](../decisions/0198-measure-service-time-with-segments.md)); open: telling people at 50, 75, and 100% |
|      | L6    | A customer return opened from a ticket         | built: `POST`, `GET /helpdesk/tickets/:id/customer-returns`, and `GET /sales/returnable-deliveries` to choose the delivery ([ADR-0286](../decisions/0286-open-a-customer-return-from-a-ticket.md))         |

### Watching a flow (E3, L3)

| Gap  | Board | What it needs                             | State                                                                                                           |
| ---- | ----- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
|      | E3    | Value per stage, and the documents at one | built: `values` in `GET /documents/pipeline`; `GET /documents/pipeline/receivable/:stage` and `/payable/:stage` |
| B-10 | L3    | Following a business flow, not one type   | built: `flowType` `order_to_cash` or `procure_to_pay`; Pembukuan has no detector to follow                      |
|      | E3    | Branch lines and which stage to highlight | owner: see [scope, SLA, and work](./scope-sla-and-work.md)                                                      |

### Customers, prints, and fields (E12, E11c, E13)

| Board | What it needs                                                                     | State                                                                                                                                                             |
| ----- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E12   | Clearing a customer's price list or payment term                                  | built: `priceListId: null`, and `POST /settlement/parties/:id/payment-terms/:side/removal`                                                                        |
| E12   | Customer group, document language, and send channel                               | built: `/sales/customer-groups`, `…/customers/:id/group`, `PUT /parties/:id/document-preferences`                                                                 |
| E11c  | Named layouts and their selection rules                                           | built, also by group and language; a currency rule waits for invoices in another currency than the legal entity's                                                 |
| E13   | Fields that reference a document; retiring an option; filtering a list by a field | built: `kind: reference`, `PUT …/custom-fields/:key/options`, `…/custom-fields/references`, `…/:key/candidates`, and `?fields=` on the customer and product lists |
| E13   | How many documents use a field or an option                                       | built: `GET /sales/custom-fields/usage` and `/product/custom-fields/usage`                                                                                        |
| E13   | A switch per field for "can be filtered"                                          | decided: no switch; every choice, reference, and yes/no field can be filtered ([ADR-0201](../decisions/0201-version-targets-and-recheck-before-sending.md))       |

### Access (E11)

| Board | What it needs                                          | State                                                                                                                                                                                         |
| ----- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E11   | Roles, who has them, and why a person may do something | built: `/roles`, `/role-grants`, `/tenant-memberships/:id/access`                                                                                                                             |
| E11   | Grants for one legal entity, branch, or warehouse      | legal entity (ADR-0187) and warehouse built, with filtered lists; no document or warehouse names a branch yet ([ADR-0199](../decisions/0199-compose-access-from-scope-time-and-exception.md)) |
| E11   | Separation-of-duties rules, violations, and exceptions | built: `/duty-rules`, a report, and exceptions; a conflict stops the grant without one ([ADR-0199](../decisions/0199-compose-access-from-scope-time-and-exception.md))                        |
| E11   | Access review campaigns                                | built: `/access-reviews`; the manager answers, an administrator after the last day ([ADR-0199](../decisions/0199-compose-access-from-scope-time-and-exception.md))                            |
| E11   | Emergency and service accounts                         | built: `/emergency-access` with uses and a review, `/access-policy` ([ADR-0199](../decisions/0199-compose-access-from-scope-time-and-exception.md))                                           |
| E11   | Role templates from modules, with versions             | built: `/role-templates`, and `/roles/:id/template` for what a new version adds ([ADR-0199](../decisions/0199-compose-access-from-scope-time-and-exception.md))                               |
| E11   | Teams, their members, and role grants to a team        | built: `/teams`, `/teams/:id/members`, and `teamId` on a role grant                                                                                                                           |
| E11   | Approver by manager, simulated before use (B-21)       | built: `resolver` on a policy step, `/approvals/policy-drafts/:id/simulation` and `/activation`, `/membership-managers`                                                                       |
| E11   | Withdraw an approval request and submit it again       | built (ADR-0174): `POST /approvals/requests/{id}/withdraw`, then `POST /procurement/purchase-orders/{id}/approval`                                                                            |
| E11   | Ask for the approval of a bill variance                | built: `POST /billing/supplier-bill-variances`                                                                                                                                                |
| E11   | Sign-in providers, directory sync, and step-up         | owner: which provider to test against (ADR-0169)                                                                                                                                              |

### Finance and the day (E6, F-series)

| Board | What it needs                                    | State                                                                                                                         |
| ----- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| E6    | What I decided today and what waits for tomorrow | built: `GET /approvals/my-day?date=`; the person's open situations are `GET /situations?ownerId=&status=open`                 |
|       | Opening receivables and payables                 | built: `POST /billing/opening-items`, and the import kind `open_item`                                                         |
|       | Opening stock                                    | built: `POST /inventory/warehouses/{id}/opening-stock`, and the import kind `opening_stock`                                   |
|       | Accepting the opening balances                   | built: `/accounting/legal-entities/{id}/migration-sign-offs` (ADR-0117)                                                       |
|       | Posting cut-off at the end of a day              | built for stock (ADR-0192) and cash (ADR-0193) per legal entity                                                               |
| E10   | Reminders to customers in bulk                   | built: proposal, holds, policy, and runs under `/communication` (ADR-0201); starting one waits for a mail provider (ADR-0148) |

### Boards without markers (E2 to E10, A1 to A7)

| Board | What it needs                                       | State                                                                                                                                                                                            |
| ----- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| E2    | One invoice a month for all deliveries              | built: `/billing/combined-invoices` ([ADR-0200](../decisions/0200-keep-each-sales-obligation-as-its-own-fact.md)); the tax document of it waits for a tax adviser                                |
| E2    | A down payment deducted from later invoices         | built: an order's advance request, and what is left of it on the invoice ([ADR-0200](../decisions/0200-keep-each-sales-obligation-as-its-own-fact.md)); the tax document waits for a tax adviser |
| E3    | Proof of delivery, and refunds as open cases        | built: Sales keeps the proof and the return, and Settlement the refund ([ADR-0200](../decisions/0200-keep-each-sales-obligation-as-its-own-fact.md))                                             |
| E3    | Review of a discount above a limit on a sales order | built: for a quotation (`SAL-QUOT-4`), and for an order without one (`SAL-ORDER-4`, [ADR-0214](../decisions/0214-review-the-discount-of-an-order-without-a-quotation.md))                        |
| E5    | Search by name, sentence, or misspelling            | built: names by the start of each word; no sentences or misspelling ([ADR-0201](../decisions/0201-version-targets-and-recheck-before-sending.md))                                                |
| E10   | A bulk job with a result per row                    | built: a reminder run, its only action, reports each customer and each invoice ([ADR-0201](../decisions/0201-version-targets-and-recheck-before-sending.md))                                     |
| E4    | Short flow names and roles in Process Studio        | deferred with the process engine: both belong to a published flow, and no draft, flow name, or grant of a flow to a role is stored                                                               |
| A6    | Partner portal                                      | deferred: accepted, a new module (ADR-0133)                                                                                                                                                      |
| A7    | Audit and governance                                | built: decision records, restricted notes, and their read log (ADR-0134, ADR-0194)                                                                                                               |
| A2    | Manufacturing and projects                          | deferred: accepted, new modules (ADR-0135)                                                                                                                                                       |
| A3    | Other countries' tax, language, and time zones      | deferred: one localization exists                                                                                                                                                                |

E4 was compared on 2026-12-24. Its short name is required to publish, has 2 to 4 characters, is unique
in the tenant, differs from the fixed items of the rail, and stays the same in a new version. Today a
release keeps only the definition's id and version, `GET /process/catalog` lists the steps a flow may
use, and `POST /process/definitions/validate` checks their references, not names or branches.

E7, E8, and E9 read what the document routes already serve. A1 to A5 were compared by their visible
text only, not field by field.

### Work boards (2026-12-31)

What the routes do not give yet, for each work board. Everything else on these boards exists.

| Board | Partly there                                                                                                                                                         | Missing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E2    | One timeline of events; the tax invoice of an advance                                                                                                                | The process panel (ADR-0278); shop, factory, contract, and project examples (ADR-0135)                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| E3    | Which stage to highlight                                                                                                                                             | A company or group level above one legal entity                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| E4    | Rules and checks of a step, from the catalog                                                                                                                         | The list of flows and a new flow, empty or copied; saving, submitting, approving, and withdrawing a draft; what a version contains, what changed, and how many documents still run on it; its short name, icon, color, and roles, outside its versions (ADR-0295); the checks before publishing and a trial of a draft on old documents (ADR-0296); the saved position of each step, and an identifier and a name for each line (ADR-0179); a condition on the total of a day, the search for documents that escape a rule, and pinned examples (ADR-0297) |
| E5    |                                                                                                                                                                      | One search over numbers and names; counted filters; text of attachments; recent searches. Sentences and misspelling are left out on purpose (ADR-0201)                                                                                                                                                                                                                                                                                                                                                                                                     |
| E6    | The hour something waits for                                                                                                                                         | Closing a personal recap, which ADR-0161 says locks nothing: the button needs a second look                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| E7    | Quantities are whole numbers                                                                                                                                         | Changing a saved draft                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| E8    | Filters by status and text; totals over everything                                                                                                                   | Columns kept per person                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| E9    |                                                                                                                                                                      | Changing a saved draft                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| E10   | E-mail leaves only where a deployment has a relay (ADR-0204)                                                                                                         | A bulk action other than reminders                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| E11   | Correcting a legal name or an address; inviting by e-mail and exporting; a step limited to one legal entity; the list of service accounts; step-up is off (ADR-0240) | The logo (ADR-0249); flows of a role; SCIM; signature and key exchange per hop; language and color vision of an account                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| E11c  | A rule by currency; the logo, codes, and conditions, which only the full form has                                                                                    | Custom fields as columns; ready styles, stamps, attachments, and channels                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| E12   | The reason of a credit limit; a preview of the next invoice before saving; correcting a name or an address                                                           | The history of one customer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| E13   | A module's code list as a target                                                                                                                                     | Fields for anything but customers and products                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| E14   | Search and category inside a price list                                                                                                                              |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| E17   | Adding a second factor happens in ZITADEL; step-up is off; choosing the emergency account                                                                            |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| E18   | Exporting the sign-in history                                                                                                                                        | Who has no second factor; integration secrets                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| E19   | Reading a stock count back; the monthly VAT return                                                                                                                   | The cash flow statement; the files a period needs and which are missing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| E21   |                                                                                                                                                                      | The process panel (ADR-0278)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| E22   | Supplier, document, and account in one list                                                                                                                          |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| E25   | The balance beside each account to pay from                                                                                                                          |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| E27   |                                                                                                                                                                      | Printing a delivery note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| E28   | A customer number and group in the list; what is open and overdue; supplier names and terms; filter by group; a list of outlets                                      | One row per company for all legal entities; delivery rates of an add-on                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

E15, E16b, E23, E24, and E26 lack nothing.

## Decisions (2026-11-25)

The owner took these decisions; each replaces a question this page asked before.

- **K1 Numbering follows ADR-0095.** Sales orders, purchase orders, and quotations are numbered by
  `NumberingService`, per legal entity, document type, and fiscal year, gapless, in the transaction
  that confirms (order, purchase order) or sends (quotation) the document. A draft is never
  numbered.
- **K2 Pipeline stages.** The Order-to-Cash and Procure-to-Pay stages in E3, aged from the document
  date, for one legal entity.
- **K3 Search.** Exact lookup by number first, with no projection (E5).
- **K4 Approval threshold and escalation.**
  - A purchase order above Rp 50.000.000 needs an approval: the approval policy for subject
    `procurement.purchase_order` has threshold `50000000.00`, and `ApprovalService.isRequired`
    already requires an approval for a total above the threshold. The approver is the capability
    held by the Direktur Keuangan. No seed or demo configuration of approval policies exists in the
    repository; the policy is tenant data set through `configurePolicy`.
  - A sales order had no approval then (since ADR-0214 a tenant can set one); the credit-limit gate (ADR-0108, `SAL-CREDIT-1`) already stops
    it.
  - **Escalation policy.** Work that nobody takes within 2 working days goes to the owner of the
    flow; after 2 more working days, to the supervisor. A situation of High severity escalates after
    1 working day. This is built for situations (`erp/modules/situations/src/rules.ts`), not for
    approvals.

## Order

1. E3 stages and the E5 route are decided (this page); numbering of orders and quotations (K1) comes
   first because the lookup needs the numbers.
2. E3: count queries in sales, billing, and procurement, the pipeline read, then the Yard screen.
3. E5: number lookup in each owning module, the search read, then the palette.
4. E6: the recap and the cut-offs for stock and cash are built.

Each step is one branch and one pull request, with a test for every rule it adds.
