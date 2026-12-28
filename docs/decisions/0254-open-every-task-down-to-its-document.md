# ADR-0254: Open Every Task Down to Its Document

- Status: Accepted
- Implementation: Not built (decided and drawn in the mockups)
- Date: 2026-12-28
- Compatible with: ADR-0161, ADR-0162, ADR-0177, ADR-0250, ADR-0252
- Amends: None
- Supersedes: None
- Superseded by: None
- Changes: `docs/design/DESIGN.md`, `docs/architecture/design-system.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The order of the work: [`./0162-keep-scope-per-tab-and-order-perlu-tindakan-by-ownership-and-urgency.md`](./0162-keep-scope-per-tab-and-order-perlu-tindakan-by-ownership-and-urgency.md)
> - Pages and their addresses: [`./0252-leave-open-pages-to-browser-tabs.md`](./0252-leave-open-pages-to-browser-tabs.md)

## Context

A first drawing of the home screen put 20 waiting documents in two rows, and one of them had a button that approved 18 at
once. The maintainer rejected it on 2026-12-28: nobody could see the 18, or open one of them. He asked for a pop-up in the
design system, and for every single task to open down to the document page that is already designed (mockup E2).

## Decision

1. **Every task opens its document.** The whole row in "Perlu tindakan" is the target, not only the name. A decision button
   in the row keeps its own action.
2. **There are three steps, and they show the same document:** the card, the pop-up, and the document page. A decision in
   one of them holds in the others.
3. **One task goes straight to its page.** The pop-up is only for a row that stands for several documents.
4. **Documents of one kind, from one source, with one decision to make, share a row.** The count on the card stays the
   number of documents. The row has no approve button. Its button says "Periksa 20" and opens the pop-up.
5. **The pop-up lists the documents on the left and shows one on the right.** Those that need a look come first, with the
   reason, and have no checkbox. Only documents that repeat as usual can be checked and approved together. After a decision
   the next document opens. "Buka dokumen" opens the page.
6. **The document page has one shape for every kind of document (E2):** the head with its fields, the chain of related
   documents, the decision, and the timeline. A journal adds its lines. A side list holds the other tasks that wait, and
   each of them opens too. After a decision the main button opens the next one. The way back leads to the pop-up at the
   same document.
7. **A pop-up has one of three sizes:** 460px to confirm one thing, 600px for a short form, and 1000px by at most 680px to
   check several documents. Up to 720px of screen width it is a sheet from the bottom.
8. **Every pop-up behaves the same.** Its title says what it holds, and it has one main button, at the bottom right. Escape,
   the close button, or a click outside closes it, and a form with changes asks first. Focus starts at the title, stays
   inside, and returns to what opened it. Closing decides nothing. No pop-up opens another pop-up or opens by itself.
9. **The card is a folder in sage.** Up to three sheets of paper behind it stand for the waiting documents, and there are
   none when nothing waits. Up to five rows all show. With more, the first three show, with "Lihat N lainnya". Only this card has the shape.
10. **The home screen turns into the queue at ten rows at the start of the day,** counted after documents are grouped.
11. **A draft shows its name, not a number.** The number comes when the document is posted.

## Alternatives

- **One button that approves the whole group.** Fast, but it approves what nobody saw.
- **Twenty rows on the card.** They push everything else off the screen.
- **Open the page for each document, without a pop-up.** Right for one task. For twenty similar ones it is a long way back
  and forth.
- **A pop-up for a single document.** It repeats the page in a smaller space, and it has no address to share.
- **Count documents for the queue.** Twenty similar journals would then replace the home screen for one row.

## Consequences

- A group needs a rule that says what is unusual. Each kind of document gives its own reasons, and a kind without such a
  rule offers no checkboxes.
- The code has a dialog in two widths today (`apps/web/src/ui/primitives/dialog.tsx`). It needs the third when the screens
  are built.
- The boards E11, E14, and E15 already use the first two sizes.

## Implementation status

- [x] The mockups: `S7-W13` (playable) and `DS-pop-up` on the canvas
- [x] The map card on every home screen (S7, A, and `UT`)
- [ ] The document page of E2 on `A3` and `A4`, which still show their own
- [ ] The application
