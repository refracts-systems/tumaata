# ADR-0232: Count Time Worked Against an Agreement

- Status: Accepted
- Implementation: Implemented
- Implemented in: `de06d19c` (2026-12-25)
- Date: 2026-12-25
- Compatible with: ADR-0190, ADR-0198, ADR-0200, ADR-0231
- Supersedes: None
- Superseded by: None
- Changes: `extensions/helpdesk/RULES.md`, `docs/proposals/depth-foundations.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Service agreements: [`./0198-measure-service-time-with-segments.md`](./0198-measure-service-time-with-segments.md)
> - Charging for the excess: [`./0231-say-what-an-order-line-is-for.md`](./0231-say-what-an-order-line-is-for.md)
> - Current rules: [`../../extensions/helpdesk/RULES.md`](../../extensions/helpdesk/RULES.md)

## Context

A support contract often includes working time: ten hours each month, or forty for the year. ADR-0198 keeps what such a
contract promises about speed, and nothing about time. The clocks of a ticket cannot answer how much was used. They measure how long a customer
waited, not how long somebody worked.

What others do:

| System | Behavior |
| --- | --- |
| Dynamics 365 | An entitlement has terms in hours. [They go down when the case is resolved](https://learn.microsoft.com/en-us/troubleshoot/dynamics-365/customer-service/entitlements/decrementing-entitlement-terms), from the completed activities, and new cases can be refused when none are left |
| Odoo | [Time logged on a ticket](https://www.odoo.com/documentation/17.0/applications/services/helpdesk/advanced/track_and_bill.html) lowers the hours that remain on a sales order at once, and turns red below zero |

In both, a balance goes down. A balance does not say which work it stands for once a line of it was wrong.

## Decision

1. **Time worked is a fact on a ticket:** who, which day, how many minutes, and what was done. The person who worked records it. Nobody
   records it for somebody else.
2. **It is withdrawn, not edited.** Its author or whoever assigns tickets withdraws it with a reason, and the right time is
   recorded again. The database refuses any other change.
3. **An agreement can include time,** each month or once for all of it. It is a term like the others, so it never changes: another amount
   is another agreement.
4. **What is used is computed, not stored.** It is the sum of the time on the customer's tickets in the period, with the tickets behind it. Since two
   agreements of a customer never overlap, the day of the work decides which one it uses. A
   withdrawal or late entry is right at once, also for a past month.
5. **A month starts anew.** What is left of it is gone. An allowance that may be saved up is one for the whole agreement.
6. **Free is said, with a reason.** Repairing our own mistake takes time and should not cost the customer any. It is counted apart, so the
   company sees what it gave away.
7. **Nothing stops when the time is used up.** The rest goes below zero and is shown. Whether a server that is down is still repaired is a
   person's decision, and so is charging for the excess, as an order line that says the month (ADR-0231).

## Alternatives

- **Refuse a ticket when no time is left,** as Dynamics 365 can. The problem would then come by phone and be written nowhere.
- **Take the time from the clocks of a ticket.** A clock runs while nobody works, and two people can work at once.
- **Count when the ticket is resolved.** A long ticket would use up a month without anybody seeing it.
- **Invoice the excess automatically.** The price of extra time is not a term of the agreement yet, and a wrong invoice costs more than a
  missing one.

## Consequences

- An agreement that ends earlier leaves time worked after its last day without an agreement. It stays on the ticket.
- Time does not reach payroll or the cost of a project. If projects come, they can read the same facts.
- Whoever keeps agreements is told before the time is used up (ADR-0233).

## Validation

`tests/chains/agreement-hours.postgres.test.ts`: a repeated request, months that start anew, an allowance for a whole agreement, going below
zero, free time, two agreements after each other, withdrawal, and who may do which.
