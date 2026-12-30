# ADR-0268: Undo What Can Be Undone and Ask Only Before the Rest

- Status: Accepted
- Implementation: Partial (the mockups, and the command that takes back a decision)
- Date: 2026-12-28
- Compatible with: ADR-0128, ADR-0177, ADR-0209, ADR-0256, ADR-0257, ADR-0267
- Supersedes: None
- Superseded by: None
- Changes: `docs/design/DESIGN.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The order of the layers: [`./0267-stack-floating-surfaces-in-one-order.md`](./0267-stack-floating-surfaces-in-one-order.md)
> - The mockups: [`../design/tumaata/README.md`](../design/tumaata/README.md)

## Context

The mockups had buttons, dialogs, menus, and messages, and no rule for which one an action needs. A dialog that asks
"Are you sure?" before everything teaches people to press "Yes" without reading, also when it matters. The dialogs of
the mockups also behaved differently: some closed with Escape, some did not, and the command window had no arrow keys.

## Decision

1. **An action that can be undone runs at once.** A message then says what happened, offers "Urungkan", and says until when.
2. **An action that cannot be undone asks first,** in a small dialog. Its title names the action, its text names the object
   and the effect, and the focus starts on "Batal".
3. **A message is never the only place of an action.** What it offers is also on the row or in the document, because the
   message goes away.
4. **There are three messages.** A success closes after 8 seconds, and the time stops while a person points at it. Running
   work stays until it is finished, and becomes its result. A failure stays until it is closed, and says what still holds.
   One message shows at a time. Opening a dialog closes an old success.
5. **The surface follows the need:** a reason or a few fields use a medium dialog, a look at one document uses a drawer,
   several documents use a large dialog one by one, and a question to the submitter turns the bar into a field (ADR-0257).
6. **No dialog opens above a dialog only to warn.** An unsent reason is protected in the footer of the same dialog.
7. **A menu lists only what applies to that row now.** Everything in it is also in the command window (Ctrl K), which puts
   the actions for the active row first. A right click is never the only way.
8. **A tooltip, a card on a name, and an explanation of a number never hold anything a person must read.**
9. **Every dialog has the same keys.** Escape closes the highest one, Tab stays inside, and the focus returns to what opened
   it. A click outside closes it only if it has no field.
10. **The focus ring is dark sage everywhere.** The old dark orange looked like an error.

## Alternatives

- **Confirm every decision.** It feels safe, and people stop reading the question.
- **Never confirm, and offer an undo for everything.** A deleted draft and a sent letter cannot come back.
- **Keep several messages in a stack.** The stack covers the rows that the person decides about.

## Consequences

- A user can decide about many documents quickly, and correct a slip without asking somebody.
- "Urungkan" after an approval uses the command of ADR-0276. The screen offers it only while the decision can be taken
  back.

## Implementation status

- [x] The board `PR-5-bertindak`, in four languages, light and dark, and at the width of a phone
- [x] The dialogs and command windows of 15 mockups, and the focus ring in all active mockups
- [x] A command with which an approver takes back an own decision before the next step uses it (ADR-0276)
- [ ] The application, from January 2027
