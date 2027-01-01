# ADR-0201: Version Targets and Recheck Before Sending

- Status: Accepted
- Implementation: Partial
- Implemented in: `168f4cbe` (2026-12-24), `df311c55` (2026-12-24)
- Date: 2026-12-24
- Amends: None
- Compatible with: ADR-0130, ADR-0139, ADR-0141, ADR-0155, ADR-0189, ADR-0194
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0204 (a route starts a reminder run), ADR-0212 (what follows a promise to pay),
  ADR-0306 (spelling mistakes are met)
- Changes: `docs/architecture/communication.md`, `docs/architecture/search-architecture.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - How the foundations fit together: [`../proposals/depth-foundations.md`](../proposals/depth-foundations.md)
> - Communication: [`../architecture/communication.md`](../architecture/communication.md)
> - Search: [`../architecture/search-architecture.md`](../architecture/search-architecture.md)
> - Escalation by e-mail: [`./0141-send-situation-escalations-by-email.md`](./0141-send-situation-escalations-by-email.md)

## Context

Four smaller choices were open: who sets KPI targets, how reminders go out in bulk, whether a person can
turn e-mail off, and how names are searched. They share one risk: showing or sending something that was
true earlier as if it were true now.

## Decision

1. **A KPI target is a dated version** for one KPI, one legal entity, and a range of months, with who set it
   and why. It needs its own capability. A past month keeps the target that applied then; a correction
   is a new version and is visible. A KPI without a target says so and gets no color. A group target is
   its own figure and is never the sum by itself.
2. **A reminder run has three moments: propose, review, send.** The proposal lists each customer, the open
   items, the level, and who was left out and why. A person removes or postpones rows and starts the run.
3. **Each message is checked again just before it leaves.** An item paid, disputed, or credited meanwhile
   leaves the message, and a message with nothing left is not sent. The run reports sent, skipped with the
   reason, failed, and unknown. An unknown result is never sent again by itself (ADR-0141).
4. **Automatic sending is a later setting of the same run,** not another path. It needs a tenant's own
   history of reviewed runs first.
5. **Message, recipient, moment, and channel are independent.** A layout never picks recipients, and a
   channel never decides whether to send. The first channel is e-mail through one SMTP relay per
   deployment; WhatsApp or a portal would be another channel.
6. **A person may turn off e-mail per kind of message.** The notice inside tumaata stays. A tenant can
   require e-mail for high severity, and the preference then says so instead of pretending to work.
7. **Search matches a number exactly and a name by the start of its words,** without case or accents, from
   three letters, for customers, suppliers, and products. Spelling mistakes are not guessed yet.
8. **Search never confirms what a person may not see.** Results are filtered before they are counted, and
   a count is not shown when it would differ from the rows. Every released choice, reference, and yes-no
   field can be filtered; there is no switch per field.

## Alternatives Considered

- **Targets computed from last year.** NetSuite can use formulas. A suggestion may come later; the stored
  target stays a decision by a person.
- **Send reminders without review from the start.** Rejected: the first wrong bulk run reaches every
  customer.
- **Match any part of a word.** Rejected for now: short words match too much, and an index for it has a
  cost nobody measured.

## Consequences

### Positive

- Old months keep their meaning, and customers who paid this morning get no reminder at noon.

### Negative

- The review takes a person's time on each run.
- Someone who types the middle of a name finds nothing; the empty state says how search works.

## Validation

- Changing this month's target leaves last month's status alone.
- An invoice paid between review and sending is not in the message, and the run says why.
- A person without access to a customer gets the same answer as for a customer that does not exist.

## Implementation status

Partial as of 2026-12-24. The rules are `INS-TARGET-1` and `INS-TARGET-2` in
[Insights](../../erp/modules/insights/RULES.md).

- [x] KPI targets as dated versions, for a legal entity and for a unit (decision 1)
- [x] Reminder runs that are proposed, reviewed, and rechecked before each message (decisions 2, 3, and 5),
      as [communication.md](../architecture/communication.md) §6.7 describes
- [ ] Automatic runs (decision 4). They wait for a tenant's history of reviewed runs. A person
      starts a run once the deployment sends e-mail (ADR-0204)
- [x] E-mail preferences per kind of message, and a severity from which the tenant requires it
      (decision 6), as [communication.md](../architecture/communication.md) §6.6 describes
- [x] Search by the start of each word, filtered by permission (decisions 7 and 8), as
      [search-architecture.md](../architecture/search-architecture.md) describes

A target also says its direction and a tolerance. SAP keeps both on the indicator; here they belong to the
version, because a company can want more stock in one year and less in the next. Until a month is over, the
result is marked as not final, so half a month of sales is not shown as a miss.

A reminder's level rises by one per message and never beyond what the days overdue allow. SAP does the same;
Odoo goes by days alone, which can make the last warning the first thing a customer reads. A dispute, a
promise to pay, and a postponement are one kind of record, a hold, on an invoice or on the whole customer.
It only stops reminders: the debt, its due date, and the aging stay as they are.
