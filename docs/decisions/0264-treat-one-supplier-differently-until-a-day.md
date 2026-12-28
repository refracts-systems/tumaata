# ADR-0264: Treat One Supplier Differently Until a Day

- Status: Accepted
- Implementation: Partial
- Date: 2026-12-28
- Compatible with: ADR-0192, ADR-0199, ADR-0259, ADR-0260
- Amends: ADR-0261 (decision 5: beside the setting of the legal entity, a supplier can have an exception)
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/billing/RULES.md`, `docs/design/refusals-on-screen.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The setting this is an exception to: [`./0261-choose-what-happens-with-a-bill-that-looks-like-another.md`](./0261-choose-what-happens-with-a-bill-that-looks-like-another.md)

## Context

ADR-0261 has one setting for all suppliers of a legal entity. One supplier that numbers equal deliveries one after another
then forces a choice: an approver looks at every neighbour, or the setting becomes milder for everybody. The second one is
what people do, and it opens the gate for the supplier that sends a bill twice.

An exception that never ends is forgotten. It stays when the supplier has changed its numbers, or its people.

## Decision

1. **A legal entity can set any of the four cases for one supplier.** The exception wins, and a case that it leaves out
   follows the setting of the legal entity, also when that changes later.
2. **It has a reason and a last day, at most a year away.** After that day the setting counts again by itself. Whoever still
   needs the exception decides it again.
3. **The two limits stay.** The same number is never only a warning, and no case can be ignored.
4. **The same person decides as for the setting:** `billing.bill_control.configure`, which the finance director has.
5. **Nothing is overwritten.** A change, an end, and every exception from before stay readable, and each bill that was marked
   or held names the exception that decided it.
6. **It is an exception to the controls of bills, not only to this one.** The tolerance of ADR-0260 can become another field
   of the same exception, with the same reason and end.

## Alternatives

- **A setting for each supplier without an end.** It is the same thing without the moment at which somebody looks again.
- **An exception for a group of suppliers.** A group changes, and nobody would see that a supplier fell under a milder rule.
- **Learn it from the approvals.** A supplier whose bills were always approved is also the best place to hide a second one.
- **An approval of each exception.** The finance director is the last step already; the reason and the end stay readable.

## Consequences

- The day is that of the legal entity (ADR-0192), so the last day ends at its own midnight.
- Opening items are still refused for a repeated number, whatever an exception says.
- Nobody is told that an exception ends soon. The list shows the last day.

## Implementation status

- [x] The exception, its end, its history, and the mark on each likeness
- [x] The mockup in the settings, `E11`
- [ ] The tolerance as a field of the exception, when somebody needs it
- [ ] The application, from January 2027
