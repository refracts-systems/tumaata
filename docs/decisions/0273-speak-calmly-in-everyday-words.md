# ADR-0273: Speak Calmly in Everyday Words

- Status: Accepted
- Implementation: Not built (decided and drawn on the board `DS-karakter`)
- Date: 2026-12-29
- Compatible with: ADR-0144, ADR-0246, ADR-0272
- Amends: ADR-0256 (decision 5: a table row is 40px tall for a mouse instead of 44px)
- Supersedes: None
- Superseded by: None
- Changes: `docs/design/DESIGN.md`, the boards of page 0

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Buttons and tables: [`./0256-make-green-mean-work-that-waits.md`](./0256-make-green-mean-work-that-waits.md)
> - Radii: [`./0272-use-four-radii-with-a-squircle-curve.md`](./0272-use-four-radii-with-a-squircle-curve.md)

## Context

The design system said which words to avoid, but not where the product stands between casual and formal, or between plain and
expert. The mockups therefore use two words for one thing: "approval" and "persetujuan" appear on one screen, and "entitas" and
"badan hukum" are used in turn. Messages have no drawing at all, and a table row has a different height on almost every board.

On 2026-12-29 the maintainer compared tumaata with Odoo and SAP Fiori on eight scales and chose the positions below. A
position is a judgment from 0 to 100, not a measurement.

| Scale                        | Odoo | SAP | tumaata |
| ---------------------------- | ---- | --- | ------- |
| Casual to formal             | 30   | 85  | 55      |
| Everyday words to jargon     | 45   | 85  | 35      |
| Calm to excited              | 80   | 40  | 10      |
| Short to explaining          | 30   | 60  | 70      |
| Roomy to dense               | 75   | 65  | 50      |
| Hard to soft                 | 35   | 60  | 75      |
| Neutral to colorful          | 60   | 40  | 45      |
| Plain to illustrated         | 75   | 60  | 45      |

## Decision

1. **Sentences are plain.** No "mohon", "silakan", or "harap". "Anda" is used only to tell the reader from someone else, never
   "kamu" or "Bapak/Ibu".
2. **A word with an everyday equal is replaced.** The board `DS-karakter` holds the list, such as persetujuan for approval, tercatat
   for diposting, batas waktu for SLA, and badan hukum for entitas. What a supplier sends is a "tagihan"; what we send a
   customer is a "faktur". Words from tax law and words the people themselves use stay: faktur pajak, PPN, nota kredit, jurnal,
   piutang, utang, jatuh tempo, termin, PO.
3. **A message has three parts:** what happened, what comes next, and why.
4. **One small drawing may stand beside a message.** It is a folder, 48px, with one of four marks: held, done, empty, or failed. A
   message that fills a page, a panel, or a pop-up can have it, at most one per screen. Rows, buttons, forms, menus, toasts,
   printed documents, and e-mails have none. The drawing never says something the text does not.
5. **A table row is 40px tall for a mouse and 44px on a touch screen.** A person can choose 32px, but never on a touch screen.
   Buttons and fields stay 44px.
6. **Nothing celebrates.** No exclamation mark, praise, "oops", face, person, or mascot.

## Alternatives

- **The language of SAP.** Exact, but people in a warehouse or a shop would have to learn accounting words first.
- **The tone of Odoo.** Friendly on the first day, but the same praise repeats every day, and it is wrong when money is held.
- **No drawings.** The earlier rule. The maintainer wants a state to be seen before it is read.

## Consequences

- The empty page keeps the stacked lines at its foot (ADR-0246); the drawing stands above, beside the text.
- Four drawings have to be kept for the light and the dark theme. They share one shape, and only the color and the mark differ.
- The translations use the same list, one word for one meaning in each language.
- Codes, addresses, and stored values do not change. Only the words on the screen do.

## Implementation status

- [x] The board `DS-karakter`
- [x] The row height on the screens of the canvas
- [x] The Indonesian words and the messages on the screens and the primitives of the canvas
- [x] The folder drawing on the screens of the canvas
- [x] The word list for English, Japanese, and Arabic (`DS-karakter`), used in the primitives
- [ ] A native reader checks the Japanese and Arabic words
- [ ] The application, from January 2027
