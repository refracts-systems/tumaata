# ADR-0276: Let an Approver Take Back a Decision Until It Is Used

- Status: Accepted
- Implementation: Partial (the backend)
- Date: 2026-12-30
- Compatible with: ADR-0128, ADR-0161, ADR-0174, ADR-0195, ADR-0218, ADR-0257, ADR-0268
- Amends: None
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/authorization.md`, the rules of Billing, Procurement, Sales, Settlement, and Quality

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - When an action offers undo: [`./0268-undo-what-can-be-undone-and-ask-only-before-the-rest.md`](./0268-undo-what-can-be-undone-and-ask-only-before-the-rest.md)
> - Withdrawing a request: [`./0174-narrow-approval-steps-with-resolvers.md`](./0174-narrow-approval-steps-with-resolvers.md)
> - Current rules: [`../architecture/authorization.md`](../architecture/authorization.md#approval-steps-and-delegation)

## Context

Approvers decide many documents in a row with one key. ADR-0268 lets such a decision run at once and offers "Urungkan"
instead of asking "Are you sure?" first. No command could do that: only the requester could withdraw, and only a request
that still waited. An approver who pressed the wrong row had to ask somebody to stop the payment by hand.

An approval matters when something acts on it: the next approver, or the document, such as a payment that is recorded.
Approvals did not know the second one, because the owner of the document only read the approval.

## Decision

1. **Who decided a step can take that decision back,** an approval or a rejection, while they are an active member. Nobody
   else can, not even the person they decided for.
2. **It ends when something used the decision,** not after a number of minutes. That is when the next step was decided, or
   when the document went on. The screen can say it in words: "sampai pembayarannya dicatat".
3. **The owner of a document says when it uses an approval,** in the transaction that acts on it (`useDecision`). Taking
   back locks the same row, so when both happen at once, exactly one succeeds. An owner whose approval was just taken back
   refuses, as it does without one.
4. **The step waits again as it did before.** It keeps its due time, so taking back is no way to win time. The clock of the
   next step starts anew when its turn comes back, and an open question of that step is closed as `reopened`.
5. **Where everyone must agree, a person takes back only their own agreement.** The agreements of the others stay.
6. **What was taken back stays in the history** with who, when, and the reason. The same person may decide again.
7. **A decision about something that is gone stands.** When goods arrive after a bill was rejected, or an inspector replaces
   a refused proposal, the owner closes the subject, so taking back cannot ask again about nothing.
8. **Decisions made before this rule count as used.** Nobody recorded what acted on them.

## Alternatives

- **A fixed time, such as 10 minutes.** It is easy to explain, but a payment can leave in the second minute, and an approval
  that nothing used after an hour is still harmless to undo.
- **Hold every decision back for a few seconds.** The next person waits for each decision, and the slip that is seen later
  still cannot be undone.
- **Let Approvals ask each module whether it used the approval.** Approvals would then know its callers, and a payment could
  be recorded between the question and the answer.
- **Undo what was done too, such as reverse the payment.** That is a new document with its own rights and its own approval.

## Consequences

- A new module that acts on an approval must call `useDecision`, or its approvals can be taken back too late. A test of that
  module shows it: after the document went on, taking back fails with `ApprovalDecisionUsed`.
- An owner that acted on an approval keeps it used, also when its document is cancelled or reversed later.
- Asking for a payment does not use the approval of its held bill. Paying the bill does.
- Governance decisions and accounting approvals have their own records and are not changed here.

## Implementation status

- [x] The command, the history, and `canTakeBack` in the decisions of a person's day
- [x] The seven documents that use an approval: a purchase order, an order, a quotation, a return, a payment, a held bill,
      and goods that never came
- [x] The release of an inspected product in the quality extension
- [ ] "Urungkan" in the application, from January 2027
