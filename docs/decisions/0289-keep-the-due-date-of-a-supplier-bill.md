# ADR-0289: Keep the Due Date of a Supplier Bill

- Status: Accepted
- Implementation: Implemented (the field on the bill form follows with the interface, from January 2027)
- Date: 2026-12-31
- Amends: ADR-0154 (due dates of supplier bills)
- Compatible with: ADR-0102, ADR-0117, ADR-0260, ADR-0277, ADR-0281, ADR-0288
- Supersedes: None
- Superseded by: None
- Amended by: None
- Changes: `erp/modules/billing/RULES.md`, `erp/modules/settlement/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Facts of a customer invoice: [`./0154-capture-invoice-facts-at-issuance.md`](./0154-capture-invoice-facts-at-issuance.md)
> - Filters of a list: [`./0288-filter-every-list-from-fields-its-owner-declares.md`](./0288-filter-every-list-from-fields-its-owner-declares.md)

## Context

A customer invoice keeps its due date since ADR-0154. A supplier bill had none: Settlement counted it from the present payment
terms of the supplier each time it read the open items. Three things follow.

- When the terms of a supplier change, the due date of every open bill changes with them, although nobody agreed on that for the
  bills that were already here.
- The date printed on the supplier's paper has no place. A bill that asks for its money sooner or later than the terms is late or
  early in the books only.
- The bill list cannot filter by the due date. Billing does not have it, and a list never reads another module's tables
  (ADR-0288, decision 12).

## Decision

1. **Every supplier bill keeps a due date from the moment it is posted**, and it never changes. PostgreSQL refuses a bill without
   one and one before the date of the bill.
2. **The paper comes first.** Whoever posts the bill may give the due date that the supplier wrote. Left out, it is the date of the
   bill plus the days of the supplier's payment terms on that day. Without terms the bill is due at once, as before.
3. **Settlement still owns the terms.** Billing declares what it needs to know, Settlement answers, and the composition root
   brings them together, as Sales does for the terms of an order. Billing does not depend on Settlement.
4. **A later change of the terms concerns later bills only.** Aging and the overdue report use the date on the bill
   (`SET-AGING-1`).
5. **Bills that already exist get the date that was counted for them on the day of the migration**, so no report changes on that
   day.
6. **A credit note has no due date.** It lowers what is owed and is never late.

## Alternatives Considered

- **Keep counting it, and let Settlement answer the filter with ids.** It would read the terms of every supplier for each page, and
  the ids of all open bills would pass between two modules.
- **Settlement writes the date into Billing when terms change.** The due date would then follow an agreement that did not exist when
  the bill came.
- **Refuse a due date that differs from the terms.** The paper is what the supplier asks. A difference is worth seeing, not a reason
  to keep the bill out of the books (ADR-0260).
- **Let someone change the date later.** A new agreement about one bill is a promise to pay, not a property of the posted document.
  It needs its own record when someone asks for it.

## Consequences

### Positive

- "Due in the next 14 days" is a condition on the bill list, served by an index.
- Changing the terms of a supplier no longer moves its open bills.

### Negative

- A term that was entered wrongly stays in the bills that were posted with it.

## Validation

- A bill of a supplier with 30 days is due 30 days after its date, and stays so when the terms become 60 days.
- A bill with a due date on the paper keeps that one. One before the date of the bill is refused.
- Repeating a request with another due date is refused.
