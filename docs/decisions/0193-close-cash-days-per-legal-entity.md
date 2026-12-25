# ADR-0193: Close Cash Days Per Legal Entity

- Status: Accepted
- Implementation: Implemented
- Implemented in: `7de9e6d8` (2026-12-24)
- Date: 2026-12-24
- Amends: None
- Compatible with: ADR-0096, ADR-0102, ADR-0187, ADR-0192
- Supersedes: None
- Superseded by: None
- Changes: erp/modules/settlement/RULES.md

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Current rule: [`SET-CASH-1`](../../erp/modules/settlement/RULES.md)
> - The proposal with the owner's decisions: [`../proposals/day-close.md`](../proposals/day-close.md)
> - The stock part: [`0192-close-stock-days-per-legal-entity.md`](./0192-close-stock-days-per-legal-entity.md)

## Context

The owner decided on 2026-11-25 that the cashier counts the cash, the supervisor approves a difference, a
legal entity has one drawer for now, over-and-short is its own posting role, and the cut-off is a hard
refusal. The ledger had one `cash` role, and nothing recorded a count. This decision covers the cash part;
it does not depend on whether the stock day is closed.

## Decision

1. **A drawer is two accounts of the chart**: where the cash is kept and the bank account it goes to.
   Settlement owns it. An entity without a drawer cannot count, and nothing else changes for it.
2. **The expected amount is the balance, not the day's movement.** It is the ledger balance of the drawer
   account at the end of the day. A close empties the drawer, so the two are equal in normal use, and
   cash that an earlier day left behind is still found.
3. **Cash that agrees closes the day at once.** One entry debits the bank and credits the drawer.
4. **A difference needs a reason and a second person.** The count waits. The approver may not be the
   counter, which the database checks too. Approving posts the deposit and the difference in one entry.
5. **A count holds its day.** From the count on, a payment through the drawer dated on that day or earlier
   is refused, so the approver decides on the amount the cashier saw. Returning the count releases it.
6. **Only the last closed day can be reopened**, with a reason and a capability of its own. The entry
   stays: the cash did go to the bank. The next count takes what was received since.
7. **Settlement reads one balance from Accounting** without the caller holding the right to read the
   ledger. A cashier sees the expected amount of the drawer and no other account.
8. **`cash_over_short` is a posting role.** Both chart templates have an account for it.

## Alternatives Considered

- **An approval policy for the difference.** Not chosen now: one supervisor is what the owner asked for.
  A policy with amounts and steps can start from the waiting count later.
- **A count that hides the expected amount from the cashier.** Not decided. The screen can leave it out,
  but the response has it.
- **Reversing the entry when a day is reopened.** Rejected: the deposit happened.

## Consequences

### Positive

- The deposit, the difference, and who decided are one record with one journal entry.

### Negative

- An entity whose chart was applied before this decision has no account for `cash_over_short`. Its first
  difference is refused with `PostingRuleNotFound` until somebody applies the chart template again, which
  adds the missing account and rule and changes nothing that is set.
- Payments of one entity take a shared lock, so they wait while a count is being recorded.

- A manual journal of an entity takes the same lock as a payment. Accounting does not depend on Settlement,
  so it runs the posting through its port `AccountDays`, which Settlement answers.

## Validation

- Cash that agrees closes the day and leaves the drawer account at zero.
- A difference without a reason is refused; with one it waits, and the counter cannot approve it.
- A payment through the drawer on a held day is refused, and one through the bank is not.
- A manual journal on the drawer account of a held day is refused and leaves nothing.
- A day before the last closed one, a future day, and a second count of a held day are refused.
- A person limited to one entity cannot count another's cash.

## Implementation status

Implemented as of 2026-12-24, without screens. The current rule is `SET-CASH-1` in
[`RULES.md`](../../erp/modules/settlement/RULES.md).
