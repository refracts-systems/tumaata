# ADR-0211: Ask for a Decision on Missing and Returned Goods

- Status: Accepted
- Implementation: Implemented
- Implemented in: `2217bee1` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0202 (decision 6: two more types and their thresholds)
- Compatible with: ADR-0129, ADR-0180, ADR-0195, ADR-0200
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/sales/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Situation types: [`./0202-let-owners-contribute-situation-types.md`](./0202-let-owners-contribute-situation-types.md)
> - Sales obligations: [`./0200-keep-each-sales-obligation-as-its-own-fact.md`](./0200-keep-each-sales-obligation-as-its-own-fact.md)

## Context

A customer received eight of ten units (ADR-0200). The delivery and its invoice stand as they were until
somebody decides to credit, deliver again, or refuse the two. Sales lists these differences and the returns
that wait, but only for a person who opens the list. If nobody does, the customer gets a reminder for goods
they never had.

## Decision

1. **Two situation types, read from Sales' own list** (`listOpenReturnWork`):

   | Type                  | About         | Opens                                      | High                         |
   | --------------------- | ------------- | ------------------------------------------ | ---------------------------- |
   | `delivery_difference` | the delivery  | at once                                    | 7 days after it was received |
   | `return_waiting`      | the return    | no decision 2 days after the request       | 7 days                       |
   |                       |               | goods not all back 14 days after the request | 30 days                    |

2. **A difference opens at once, a return only when it is late.** A difference means that the company's own
   record is wrong. A return on its way is normal work, and a situation for each one would hide the late ones.
3. **Who can do the next step is told:** the holders of `sales.customer_return.request` for a difference or a
   decision, and of `sales.customer_return.receive` for the goods.
4. **The list is no longer cut at 200 returns.** A detector resolves what the list does not name, so a cut
   list would close situations that still stand.
5. **An approval that waits stays its own situation** (`approval_waiting`). It tells the approver; this one
   tells the people who deal with the customer that their return is not finished.
6. **The source is an adapter of the application.** Situations reads Billing, and Billing reads Sales, so
   Sales cannot import Situations.

## Alternatives

- **Hold the reminder of an invoice with a difference.** Rejected here: what a customer owes is Settlement's
  fact, and a person who reviews a reminder run (ADR-0201) can leave the customer out. The situation reaches
  them earlier.
- **A type for each step of a return.** One return would close one situation and open another while the same
  person works on it.
- **Working days.** The proof and the request hold a date without a time, and goods travel on weekends too.
  Escalation still counts working days.

## Consequences

- The worker runs two more jobs per legal entity, and its service account needs `sales.order.read`.
  Without it the two types report `denied`.
- The days are constants until a pilot needs others, as in ADR-0129.

## Verification

`tests/chains/customer-returns.postgres.test.ts` follows a difference to its decision and a return from late
to received.
