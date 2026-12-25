# ADR-0230: Keep a Recall as a Record

- Status: Accepted
- Implementation: Implemented
- Implemented in: `100c4e7e` (2026-12-25)
- Date: 2026-12-25
- Amends: ADR-0210 (a recall record waited for a pilot)
- Compatible with: ADR-0196, ADR-0197, ADR-0200
- Supersedes: None
- Superseded by: None
- Changes: `extensions/quality/RULES.md`, `docs/proposals/depth-foundations.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The trace it reads: [`./0210-follow-a-lot-from-supplier-to-customer.md`](./0210-follow-a-lot-from-supplier-to-customer.md)
> - Current rules: [`../../extensions/quality/RULES.md`](../../extensions/quality/RULES.md)

## Context

The trace of a lot names every customer who received it. Nothing kept who was told, when, and what they said, so a
company that takes goods back did that in a spreadsheet beside the ERP. ADR-0210 waited with a record because its steps
depend on the trade. The steps do, but the facts do not.

Regulators ask for the same facts. In the United States a status report on a recall states
[how many consignees were notified, on what date and how, how many responded and what they had on hand, how many did not
respond, and what came back](https://www.ecfr.gov/current/title-21/chapter-I/subchapter-A/part-7/subpart-C/section-7.53).
[Effectiveness checks](https://www.law.cornell.edu/cfr/text/21/7.42) verify that consignees at the recall's depth heard of
it and acted.

What others do:

| System | Behavior |
| --- | --- |
| Oracle Product Recall Management | [Covers recalls that a supplier starts](https://docs.oracle.com/en/cloud/saas/supply-chain-and-manufacturing/25c/fampr/overview-of-product-recall-management.html). Recalls towards the company's own customers are not supported |
| Odoo | No recall of its own; [an app from its store](https://apps.odoo.com/apps/modules/18.0/moduon_recall_compliance_suite) adds one |

## Decision

1. **A recall is a record of the quality extension.** It has a number, the company that answers for it, who asked for it (the
   company, its supplier, or an authority), a reason, and its lots. It covers goods with lots only.
2. **Opening it blocks its lots everywhere,** in the same transaction. A recall whose goods can still be sold is worse than
   none. The caller needs the right to hold stock as well, because a recall is no way around it.
3. **Who has the goods is read from their movements.** Delivered and returned units per customer come from the trace.
   Nobody keeps a second list that can differ from the deliveries.
4. **People record only what the system cannot know:** that a customer was told, how, and whom we reached; and what the
   customer answered about each lot, still there or gone for good. Rows are added and never changed. The last answer counts.
5. **What is expected back is delivered, less returned, less gone.** A customer who promises to send goods back still has them.
6. **It ends clean or with a note.** While units are expected, or while the trace cannot name everybody, closing needs a
   note that says why. The report is then frozen, so a later delivery or correction does not change what was reported.
7. **Closing releases nothing.** Whether the goods can be sold again, repaired, or destroyed is a decision about stock.
8. **The rights are for the whole tenant,** one each to read, to open, to record a contact, and to close, so whoever calls
   customers need not be able to end the recall. A lot crosses warehouses and companies. The report shows only what the reader
   may see of deliveries, and says when that is not everything.

## Alternatives

- **Recall by product or serial.** A product without lots cannot tell the bad units from the good ones; for that a
  person holds the stock and writes to every customer. Serials can follow in the same tables when somebody needs them.
- **Send the messages from here.** A recall notice is a legal text that a person writes. What matters later is who heard it.
- **Classes and required depth per trade.** They differ per country and product, and change no fact kept here.
- **Create the returns automatically.** A return is agreed with a customer per delivery (ADR-0200). Its receipt is counted
  as soon as it names the lot.

## Consequences

- A recall says how far it is at any moment, without anybody adding up.
- Goods that a customer sold on are out of reach. The answer counts them as gone, and the customer has to tell their own.
- A customer who stays silent is visible in the report, but no situation is raised yet.
- Quantities are totaled per lot and never across lots, because units of measure differ.

## Validation

`tests/chains/lot-recall.postgres.test.ts`: opening twice, blocked stock, customers from deliveries, answers and corrections,
a return, refusals, a reader who may not see sales, an end with a note, and a report that later movements do not change.
