# ADR-0257: Ask the Requester Before Deciding

- Status: Accepted
- Implementation: Not built (decided and drawn in the mockups)
- Date: 2026-12-28
- Compatible with: ADR-0103, ADR-0128, ADR-0174, ADR-0218, ADR-0254, ADR-0256
- Amends: None
- Supersedes: None
- Superseded by: None
- Changes: `docs/design/DESIGN.md`, `docs/architecture/design-system.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The deadline of a step: [`./0218-give-each-approval-step-a-deadline.md`](./0218-give-each-approval-step-a-deadline.md)
> - The bar below a table: [`./0256-make-green-mean-work-that-waits.md`](./0256-make-green-mean-work-that-waits.md)

## Context

An approver can only approve or reject. When a price is higher than on the order, neither fits: approving takes the risk
unread, and rejecting makes the requester start again. So the question goes through chat, and the document does not show
why it was approved.

The mockup had a button "Tanya", but it only marked the row. There was no place to write the question, nobody was named
to answer it, and the bill left the list.

## Decision

1. **Whoever can decide a step can ask for an explanation instead.** The button is "Minta penjelasan" everywhere, with the
   key M. It is gray, because asking is a choice and not the work that waits.
2. **The question goes to one person: the requester.** It has a text and cannot be empty. The bar below the table becomes
   the field, so the person stays in the list. In the document the same bar appears below. Every row and the bar name the
   requester before anything is asked.
3. **A question decides nothing.** The request stays pending, and an open question is a record of its own, not a new
   status. A step has at most one open question.
4. **Checked rows can be asked together.** One text goes to each requester, who receives only the documents they submitted.
   The bar lists the names and how many documents each gets. It becomes one question per document, so each is answered and
   decided on its own. Different questions go through "Periksa N", which shows "1 dari 3" and names the requester of each.
5. **The request moves to "Menunggu jawaban" and out of the work of the asker.** The requester gets it under "Perlu
   tindakan". The answer brings it back to the asker, marked "Dijawab", with the answer in the bar.
6. **No clock stops.** The due time of the step stays as ADR-0218 stores it, and the due date of the bill stays visible in
   the filter. When the step is late with an open question, the requester is told as well as those who can decide.
7. **The asker can take a question back until it is answered,** and does so to decide without the answer. A decision by
   somebody else who can decide the step, or a withdrawal of the request, closes the question.
8. **Questions and answers stay in the document's timeline and are not edited.** If the answer shows that the document is
   wrong, the requester withdraws the request and corrects the document. An answer changes no amount.

## Alternatives

- **Free comments on a document.** Nobody has to answer a comment, and it does not move the work. They are not decided here.
- **Reject with a reason.** The requester must submit again, and the record shows a rejection that nobody meant.
- **Let the approver ask anyone.** More flexible, but it needs a choice for every question and may show the document to
  someone who may not read it. The requester can ask others.
- **Stop the clock while waiting.** A question would then be a way to avoid being late.

## Consequences

- Approvals needs a table for questions, commands to ask, answer, and take back, and a filter for open questions.
- The list of waiting approvals must return who submitted each document.
- A slow requester can make a step late for the approver. Both are told, and the open question shows the reason.
- The board's screen, `A7`, already uses the same name, but it does not have the field yet.

## Implementation status

- [x] The mockups: `E21`, and the rule in `DS-tombol`
- [ ] The field in `A7`
- [ ] The backend of approvals
- [ ] The application, from January 2027
