# ADR-0258: Approve a Payment Before It Is Recorded

- Status: Accepted
- Implementation: Partial
- Date: 2026-12-28
- Compatible with: ADR-0103, ADR-0125, ADR-0128, ADR-0195, ADR-0199, ADR-0200
- Amends: None
- Amended by: ADR-0262 (the bank account that a payment names is the one that counts)
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/settlement/RULES.md`, `docs/design/roles-and-duties.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Measures of an approval: [`./0195-match-approval-steps-on-released-measures.md`](./0195-match-approval-steps-on-released-measures.md)
> - Who entered the account and paid it: [`./0199-compose-access-from-scope-time-and-exception.md`](./0199-compose-access-from-scope-time-and-exception.md)

## Context

A purchase order, a quotation, and a bill that differs can wait for an approval. A payment cannot: whoever may pay
sends any amount to any supplier. Paying a bank account that the payer entered is found afterwards (`SET-PAYEE-1`),
when the money is gone.

Other systems ask before the money leaves. SAP approves outgoing payments by amount and blocks a supplier whose bank
account changed until a second person confirms it. Dynamics 365 has an approval on the payment journal and on a changed
bank account. Oracle has payment approval. Odoo pays only to an account that was marked as trusted.

## Decision

1. **A payment to a supplier is a subject of Approvals: `settlement.payment`.** It covers a payment of bills
   (`makePayment`) and an advance for a purchase order. The policy of the tenant says when one is needed, as for every
   other subject; without a step that covers the payment, it is recorded at once.
2. **A payment states three things that a step can test:** its amount, and two measures (ADR-0195).
   - `payee`: `known`, or `new` when nothing was paid to this party before by this legal entity.
   - `bank_account`: `settled`, `changed` when an account was added after the last payment to the party, or `unconfirmed`
     when nobody but the person who entered it has looked at an account.
3. **The approval is asked before the payment is recorded.** Nothing gets a number or a journal while it waits. The request
   keeps the whole payment, and the approval stands for exactly that: party, amount, account, and the bills it pays, on the
   day that was asked or later.
4. **A changed bank account voids it.** The request also keeps the bank accounts the party had. When one is added or
   changed before the payment is recorded, the approval no longer stands, because it was given for another account.
5. **Somebody else decides.** The requester never does, and neither does the person who entered a bank account that
   nobody confirmed. The new capability `settlement.payment.approve` is for the step; the policy may name another.
6. **A refund to a customer is not covered.** It gives back at most a credit note or an unused payment, and each of those
   has its own control. This can change later without changing this decision.

## Alternatives

- **Hold by amount only.** The bank account is the way money is stolen most often, and it needs no large amount.
- **A fixed number of days in which an account counts as new.** The first payment after the change is what matters, however
  late it comes. After it, the account is one that was used.
- **Record the payment and hold it.** It would have a number and a journal for money that may never leave.
- **Two approvals, one for the account and one for the payment.** Confirming the account exists already in Party. A step
  that tests `unconfirmed` asks for a decision only where that was not done.

## Consequences

- A payment names no bank account, so every account of the party counts. Naming the account on the payment is a later
  improvement.
- Party tells Settlement who entered the accounts and when, but never their numbers, so whoever pays needs no new right.
- One person can cover both a new supplier and a large amount when the steps do not overlap; overlapping steps ask for two
  people.

## Implementation status

- [x] The subject, its measures, and the check before a payment and an advance
- [x] The request with its content
- [x] The mockup of the payment screen, `E22`
- [x] The named bank account, by ADR-0262
- [ ] The application, from January 2027
