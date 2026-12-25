# ADR-0186: Keep Customer Groups in Sales and Document Preferences in Party

- Status: Accepted
- Implementation: Partial (the send channel is recorded, and nothing sends by it yet)
- Implemented in: `f6ef3a72` (2026-12-24)
- Date: 2026-12-24
- Amends: None
- Compatible with: ADR-0099, ADR-0123, ADR-0173, ADR-0175
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/sales/RULES.md`, `erp/modules/billing/RULES.md`,
  `docs/architecture/document-rendering.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Rules that select a print layout: [`./0175-choose-among-print-layouts-by-closed-rules.md`](./0175-choose-among-print-layouts-by-closed-rules.md)
> - Customers as party roles: [`./0099-make-sales-customers-party-roles.md`](./0099-make-sales-customers-party-roles.md)

## Context

The customer screen (board E12) shows a customer's group, the language of its documents, and how they
are sent. ADR-0175 lets a print layout be selected by group and by language, and lets a party's channel
win over the layout's, once an owner records those facts. No module did.

A Sales customer is a party in its customer role in one legal entity. A party is the company or person
itself, whatever its roles are.

## Decision

1. **Sales keeps the customer group.** It is a commercial choice, like the price list and the credit
   limit that the same record holds. A company that buys from two legal entities may be in a different
   group in each. A customer has at most one group, and groups have no levels.
2. **Party keeps the document language and the send channel.** They describe how a company wants to
   receive documents, so invoices, reminders, and later purchase documents can read the same answer.
   Both come from closed lists: `id` or `en`, and print, email, or both.
3. **Each is optional.** Without a value, the document's own settings apply.
4. **A document records the result, not the preference.** An invoice records the layout that was
   selected when it was issued. A later change of group or language changes no issued document.
5. **Party records the channel; Communication sends.** Recording a channel sends nothing.

## Alternatives Considered

- **Keep all three in Party.** One place to look, but the group of a company would then be shared by
  legal entities that sell to it on different terms.
- **Keep all three in Sales.** Purchase documents and reminders would have to ask Sales how to write to
  a company, also one that is no customer.
- **Use a custom field for the group.** Layout rules would then depend on a field each tenant names
  itself, which ADR-0175 excludes.

## Consequences

- Billing asks Sales whether a group exists when a layout rule names it.
- Groups cannot be removed yet, because a layout rule may name one.
- A supplier can have a document language before any purchase document reads it.

## Validation

- An invoice for a customer with a group and a language uses the layout of the group; without a layout
  for the group it uses the one for the language.
- A layout for the customer itself wins over both.

## Implementation status

Partially implemented as of 2026-12-24. The current rules are `SAL-GROUP-1` in
[`erp/modules/sales/RULES.md`](../../erp/modules/sales/RULES.md) and `BIL-PRINT-1` in
[`erp/modules/billing/RULES.md`](../../erp/modules/billing/RULES.md).

- [x] Customer groups (decision 1)
- [x] Document language, read when an invoice is issued (decisions 2 and 4)
- [ ] The send channel is recorded; nothing reads it until documents are sent by channel (ADR-0175
      decision 6)
