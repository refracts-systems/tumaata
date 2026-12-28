# ADR-0262: Name the Bank Account a Payment Goes To

- Status: Accepted
- Implementation: Partial
- Date: 2026-12-28
- Compatible with: ADR-0103, ADR-0193, ADR-0195, ADR-0199
- Amends: ADR-0258 (decisions 2 and 4: which bank accounts count; Party gives Settlement the number)
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/settlement/RULES.md`, `docs/design/refusals-on-screen.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The approval of a payment: [`./0258-approve-a-payment-before-it-is-recorded.md`](./0258-approve-a-payment-before-it-is-recorded.md)
> - Who entered the account and paid it: [`./0199-compose-access-from-scope-time-and-exception.md`](./0199-compose-access-from-scope-time-and-exception.md)

## Context

A payment says whom it pays, but not to which bank account. So an approver cannot see where the money goes, and a new
account that is not used holds back a payment to the old one. After a supplier changes its account, nobody can prove from
the payment which number was used.

Other systems put the account on the payment. Odoo has the recipient bank account on it and does not send to one that is
not trusted. SAP, Dynamics 365, and Oracle choose the account of the vendor in the payment proposal, with a default.

## Decision

1. **A payment names one bank account of the paid party.** The same field is on an advance, a refund to a customer, and
   the request for an approval, so that a transfer file can later read it from one place.
2. **It is required when the money leaves a bank for a supplier.** A bank is an account of the ledger that has bank
   statements, or the one that the cash of a drawer is brought to. Cash from a drawer goes to no bank account. A refund may
   name one and does not have to.
3. **The payment keeps a copy that never changes:** bank, number, and holder as they were that day. Party stays the owner of
   the account itself.
4. **The approval looks at the named account only.** It is `unconfirmed` when nobody confirmed it, and `changed` when it was
   never paid before and is newer than the last payment, or takes the place of an account that was paid. The approval covers
   this account: another one, or another number on it, is asked for again.
5. **The system proposes, a person chooses.** The proposal is the account that was paid last, or else the only confirmed
   one. A payment without a choice is refused, not filled in.
6. **Whoever may pay sees the numbers** of the party they pay (`settlement.payment.make`), because nobody can choose an
   account that they cannot see.

## Alternatives

- **A main account that is stored on the supplier.** Somebody has to maintain it, and changing it is one more way to move
  money. The last paid account needs no care, and it is right as long as nothing changed.
- **Fill in the account when there is only one.** The first payment to a wrong account is the one that costs money. One
  look at it is cheap.
- **Only a reference to the account in Party.** A correction there would rewrite the history of payments.
- **Required for every payment.** Cash has no account to name.

## Consequences

- A payment that names no account keeps the rule of ADR-0258: every account of the party counts. Payments before this
  decision stay as they are.
- The bank becomes known with its first statement. Before that, a transfer without an account is still recorded, and an
  account that was named is still kept.
- A bank statement line says what the bank wrote about the other side as text. Comparing it with the kept number is a
  later step.

## Implementation status

- [x] The field on a payment, an advance, a refund, and a request, with the copy
- [x] The approval on the named account, and the list to choose from
- [x] The mockups of paying a supplier, `E25`, and of the approval, `E22`
- [ ] The application, from January 2027
