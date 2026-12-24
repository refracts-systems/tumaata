# Proposal: Foundations for Depth

> **Status:** Direction, 24 December 2026. The owner accepted the 21 choices behind it and asked that
> none of them close off later depth. The decisions are in ADR-0195 to ADR-0201. The levels and the order
> below are a plan, not current rules. Built so far: approval measures with the discount of a quotation,
> service hours with two clocks, and identity for stock on hand; each ADR says what is still missing.
>
> **Sources of the 21 choices:**
> [`owner-decisions-erp-comparison.md`](../architecture/reference/owner-decisions-erp-comparison.md)
>
> **Related:** [`./erp-module-parity-plan.md`](./erp-module-parity-plan.md) ·
> [`./extension-gaps.md`](./extension-gaps.md) ·
> [`./scope-sla-and-work.md`](./scope-sla-and-work.md) ·
> [`./mockup-screens-backend.md`](./mockup-screens-backend.md) ·
> [`../product/vision.md`](../product/vision.md)

## The idea

The large suites are deep because each feature has many options. The options often overlap: a status
means a place, a role means a warehouse, a document type means a billing rule. tumaata aims for the same
reach with few facts that do not depend on each other. Depth then comes from combining them.

A design passes when it answers yes to all five:

1. **One fact, one owner.** No value is stored twice or implied by another.
2. **Independent.** Changing one fact leaves the others alone. Blocking a lot does not move it.
3. **Closed set, open data.** Behaviors are few and enforced by the database; reasons, targets, and
   policies are the tenant's data.
4. **Explainable.** The screen can say which rule and which evidence led to this answer.
5. **Extends by adding.** The next level is a new row, kind, or owner, not a changed meaning.

## The foundations

| Foundation | Independent facts | Decision |
| --- | --- | --- |
| Approval | released measure × condition × who × how many × frozen evidence | [ADR-0195](../decisions/0195-match-approval-steps-on-released-measures.md) |
| Stock | identity × place × condition × promise; value stays apart | [ADR-0196](../decisions/0196-give-stock-on-hand-an-identity.md), [ADR-0197](../decisions/0197-separate-stock-condition-from-identity-and-place.md) |
| Service time | calendar × target × segments × threshold | [ADR-0198](../decisions/0198-measure-service-time-with-segments.md) |
| Access | person or team × role × place × period | [ADR-0199](../decisions/0199-compose-access-from-scope-time-and-exception.md) |
| Sales obligation | ordered, delivered, received, returned, invoiced, credited; advance received, used, refunded | [ADR-0200](../decisions/0200-keep-each-sales-obligation-as-its-own-fact.md) |
| Message | content × recipient × moment × channel × result | [ADR-0201](../decisions/0201-version-targets-and-recheck-before-sending.md) |
| Target | figure × place × period × version | [ADR-0201](../decisions/0201-version-targets-and-recheck-before-sending.md) |

They combine without knowing each other. A customer return enters as `inspection` stock; its release is an
approval with a measure; the approver's right is a grant for that warehouse; a late decision is a
situation; the credit note leaves as a message.

## Depth per foundation

"First" is what the accepted boards need. "Then" fits the same facts and waits only for its turn. "Later"
waits for a named user, but must stay possible. "Kept open by" is what the first version must not break.

### Service time

| Level | Content |
| --- | --- |
| First | Two clocks, pause with evidence, working hours with time zone, thresholds, reopening, the list of segments on the ticket |
| Then | Targets per customer contract, hours used against a contract, monthly compliance per customer and team, a forecast of what will be late today |
| Later | Agreements with suppliers and between teams, several calendars for work handed between time zones, credits owed for a missed promise |
| Kept open by | Storing the calendar version, the target's source, and segments instead of one due time |

Dynamics 365 already has conditions per target, warning and failure actions
([enhanced SLA](https://learn.microsoft.com/en-us/dynamics365/customer-service/administer/create-enhanced-sla)),
and a choice by entitlement before the default
([apply SLAs](https://learn.microsoft.com/en-us/dynamics365/customer-service/administer/apply-slas)).
The first version is behind it on contracts. Its own strength is the evidence for each pause.

### Stock: identity, condition, trace

| Level | Content |
| --- | --- |
| First | Identity for stock on hand, three conditions, release by quality, block a lot everywhere |
| Then | Trace from a lot to its supplier, its remaining stock, and its customers; a recall with a list of who to call; supplier lot number, production and best-before date; first expired first out as a proposal a person can change; inspection of returns and of lots near expiry |
| Then | Sampling plans, results per characteristic, and a quality level per supplier that tightens or relaxes inspections |
| Later | Split and merge a lot with its ancestry, bins, handling units, stock owned by someone else, attributes and grade of a lot, cost per lot |
| Kept open by | Conditions that are no place, a trace that reads movements with their source, and lot ancestry as its own relation |

SAP moves between normal, reduced, tightened, and skipped inspection by supplier history
([dynamic modification](https://learning.sap.com/courses/implementing-sap-s-4hana-quality-management/setting-up-dynamic-modification_ead5a5e0-ba61-4dee-9533-f152b8c981bc))
and starts inspections from receipts, production, deliveries, and expiry
([inspection lot](https://learning.sap.com/courses/applying-sap-s-4hana-quality-management/using-the-inspection-lot_e117d3a1-e7ce-4aad-9246-c0f176f8e388)).
Dynamics 365 blocks by hand, by quality order, and by status
([inventory blocking](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/inventory-blocking)).
Oracle E-Business Suite lists lot split, merge, and translate as transaction actions
([user's guide](https://docs.oracle.com/cd/E18727_01/doc.121/e13450/T291651T291655.htm)). All of that is
ahead of tumaata today.

### Approval

| Level | Content |
| --- | --- |
| First | Measures, conditions, one or everyone, a reason for a rejection, people who took part are excluded |
| Then | Deadline per step on the working calendar with escalation, more resolvers (cost center, warehouse, project), one screen that compares a changed document with the approved one |
| Later | Majority, an approval outside tumaata by a signed link, a process in Process Studio that calls the same step |
| Kept open by | Freezing measures and the number needed on the request, and keeping conditions closed |

### Access

| Level | Content |
| --- | --- |
| First | Warehouse, emergency grant, exception for a conflict, review by the manager, role templates |
| Then | Branch, access requested by the person and approved, a check of documents for conflicts that happened, last use of a grant as evidence in a review, joiner and leaver tasks |
| Later | Department, cost center, project, and field-level limits such as hiding cost; provisioning by SCIM |
| Kept open by | One kind of grant with a place and a period, and places that come from the stored record |

### Sales obligation

| Level | Content |
| --- | --- |
| First | Proof of delivery, return with an outcome per line, discount review, monthly invoice, down payment |
| Then | Replacement deliveries, a restocking fee, invoicing by milestone, a promised date with its reason, a statement per customer of every obligation |
| Later | Blanket orders, consignment, rental deposits, rebates, revenue recognized over time |
| Kept open by | Facts per line that are sums of documents, and tax documents left to the localization |

### Message, target, and search

| Level | Content |
| --- | --- |
| First | Reviewed reminder run, check before each message, preference per kind, dated targets, names by the start of a word |
| Then | Levels with fees, a promise to pay that pauses reminders, automatic runs, targets per branch or team, saved searches that can be shared |
| Later | WhatsApp and a customer portal as channels, a suggested target from history, spelling tolerance |
| Kept open by | Separate content, recipient, moment, and channel; targets as versions |

## What tumaata still lacks

This list is about depth in the areas above. Whole modules are in the
[parity plan](./erp-module-parity-plan.md).

| Gap | Why it matters | Where it goes |
| --- | --- | --- |
| A customer's return has no document | A credit note returns no goods (`BIL-CREDIT-1`), so stock is corrected by hand | Sales, ADR-0200 |
| Goods never arrive in inspection by themselves | Someone has to hold them after receipt | A quality module, ADR-0197 |
| No trace from a lot to every customer | A recall needs it within hours | Documents reads Inventory and Sales, after ADR-0196 |
| Time only in whole working days | A promise of four hours cannot be measured | Helpdesk, ADR-0198 |
| No contract for service | Every customer gets the same promise | Helpdesk, after ADR-0198 |
| No sampling or supplier quality level | Every receipt is checked fully or not at all | A quality module, after ADR-0197 |
| Warehouse staff see the whole legal entity | Too much access in a company with several sites | Authorization, ADR-0199 |

## Order

Each line is one or more pull requests that ship on their own. Lines in the same step do not wait for
each other.

1. **Approval measures** (0195), **service time** (0198), and **identity for stock on hand** (0196). They
   change existing rules, so later work should start from the new ones.
2. **Stock condition** (0197), **conflict exceptions and emergency grants** (0199), and **targets** (0201).
3. **Returns, proof of delivery, and discount review** (0200), which use 0195 and 0197.
4. **Monthly invoice and down payment** (0200), after a tax adviser confirmed the Indonesian documents.
5. **Warehouse grants, access reviews, and role templates** (0199); **reminder runs** (0201), which need
   the e-mail provider the owner chooses; **name search** (0201).
6. The "Then" rows, starting with the lot trace and recall, and service contracts.

A foundation counts as done when its first user is built, the database enforces its rules, and one
"Then" row was added without changing a table's meaning. That last test shows whether it really is
independent.

## Left out on purpose

- **A tenant's own formulas, scripts, or stock conditions.** They cannot be explained or enforced.
- **A general rule engine or work service.** Each foundation has an owner and a first user.
- **Code for the "Later" rows.** They get a place in the model now and code when somebody needs them.
- **A risk register,** until a pilot has an audit committee. Printing the approval of a document comes
  from the frozen request and needs no register.
