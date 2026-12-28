# ADR-0261: Choose What Happens with a Bill That Looks Like Another

- Status: Accepted
- Implementation: Partial
- Date: 2026-12-28
- Compatible with: ADR-0103, ADR-0174, ADR-0260
- Amends: ADR-0259 (decisions 1 and 5: a legal entity may hold a repeated number, and may refuse or only mark one that looks alike)
- Amended by: ADR-0264 (a supplier can have an exception with a reason and an end)
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/billing/RULES.md`, `docs/design/refusals-on-screen.md`, `docs/design/roles-and-duties.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The number this is about: [`./0259-refuse-the-same-supplier-invoice-twice.md`](./0259-refuse-the-same-supplier-invoice-twice.md)
> - The hold this uses: [`./0260-post-a-bill-that-differs-and-hold-its-payment.md`](./0260-post-a-bill-that-differs-and-hold-its-payment.md)

## Context

ADR-0259 refuses a repeated number and holds the payment of one that looks alike, for everybody. Suppliers differ. One
numbers its invoices one after another, and a hold for every neighbour costs an approver time each day. Another starts again
from one every year, and refusing the number stops a real debt from being recorded.

A third sign was not used at all: a bill with the date and the total of an earlier one, and quite another number. That is how
a copy with a new number looks, and also how two equal deliveries in a day look.

Two switches, one for "warn" and one for "block", would allow combinations that mean nothing.

## Decision

1. **There is one choice for each case.** _Warn_ posts the bill and lets it be paid. _Hold_ posts it, and its payment waits
   for an approval (ADR-0260). _Refuse_ does not post it. Each of them names the other bill and what is alike.
2. **There are four cases,** compared with the bills of the same supplier in the same legal entity that are not credited in
   full:

   | Case                                                      | Default | Other choices |
   | --------------------------------------------------------- | ------- | ------------- |
   | The same number                                           | Refuse  | Hold          |
   | The same number without punctuation and leading zeros     | Hold    | Warn, refuse  |
   | The same date and total, and a number one character apart | Hold    | Warn, refuse  |
   | The same date and total, and any other number             | Warn    | Hold, refuse  |

   When a bill looks like several others, the strictest choice counts.

3. **Two limits cannot be set.** The same number is never only a warning, and no case can be ignored. PostgreSQL keeps the
   first one too.
4. **What was found stays with the bill.** Every warning and every hold is a row that never changes, with the other bill and
   the choice of that day, so an auditor can list what was paid in spite of a warning.
5. **A legal entity sets it, next to the tolerance,** with the same permission of the finance director. Every change is a new
   row with who and when. It counts from the next bill; earlier ones keep what was decided for them.
6. **The person who enters a bill can ask first.** The same comparison answers before posting, so a wrong number is corrected
   while the paper is at hand.
7. **Opening items stay as they are.** A repeated number is refused whatever the setting says, because loading the same
   paper twice is always a mistake (ADR-0259, decision 3).

## Alternatives

- **A warning for the same number.** It is the strongest sign of a second bill, and people learn to press a warning away.
- **Let a case be switched off.** Nobody could tell later whether a bill was looked at or never compared.
- **A setting for each supplier.** It fits better, and it is one more thing to keep for each of them. ADR-0264 adds it as an
  exception to the setting of the legal entity.
- **Ask for a reason when a warning is passed.** Most warnings are equal deliveries. A reason typed every day says nothing.

## Consequences

- With _hold_ for the same number, two standing bills can have it. The number is free when all of them are credited in full.
- A bill is marked with at most five warnings, because many equal deliveries in a day would add nothing.
- Bills posted before this rule are not compared again. A hold from before keeps the bill that it looked like.

## Implementation status

- [x] The four cases, the setting for each legal entity, and the record of every change
- [x] The question before posting, and the list of what was found
- [x] The mockups of the setting and of entering a bill
- [ ] The application, from January 2027
