# ADR-0246: Draw the Name as the Logo

- Status: Accepted
- Implementation: Partial
- Date: 2026-12-28
- Compatible with: ADR-0158, ADR-0177
- Amends: ADR-0152 (decision 4, the mark)
- Supersedes: None
- Amended by: ADR-0249 (decision 7, the customer's logo in the top bar)
- Superseded by: None
- Changes: `docs/design/DESIGN.md`, `docs/design/tumaata/README.md`, `docs/product/name.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The name: [`../product/name.md`](../product/name.md)
> - Files and rules: [`../design/tumaata/README.md`](../design/tumaata/README.md)

## Context

The logo was a "t" in a frame with cut corners, in the navy of the earlier palette, beside the name. The design system no
longer has that navy or cut corners: its surfaces are round, and the active tab joins the sheet with concave corners.

The maintainer compared five directions, then variants of two of them, beside SAP, Odoo, Oracle, Dynamics 365, ERPNext,
and Workday. A symbol beside the name in Inter Tight looked like two unrelated things.

## Decision

The maintainer decided on 2026-12-28.

1. **The name is the logo.** "tumaata" is drawn in its own letters, and no symbol stands beside it.
2. **The letters come from the frame.** Each "t" has the concave joints of the active tab and is split in two: its upper
   part is the tab on its sheet, its lower part the next document. The bar of the last "t" runs into the last "a".
3. **The weight is 20,** the width of a stem where the logo is 86 high.
4. **The first "t" alone is the symbol,** for the app icon, the browser tab, and the top bar over a narrowed
   spine. At 16px it has its own drawing.
5. **Colors:** ink `#1C1C1E` with sage `#5A7A6F` on light, and `#EEF3F0` with `#8FB3A5` on dark. With one color, the
   logo is dark sage `#3E574F` on light, `#8FB3A5` on dark, and white on sage. A black-only print uses black.
6. **Limits:** the name is at least 18px high, and below that the symbol is used. The space around it is at least one stem.
7. **In the top bar the logo has one color, dark sage,** and is 20px high, in line with the names of the flows below it
   ([ADR-0248](./0248-show-the-spine-with-full-names.md)). The name in full color belongs outside the work screens:
   sign-in, the website, and covers. A customer can put its own logo in the top bar
   ([ADR-0249](./0249-show-the-customer-logo-in-the-shell.md)). The logo is never louder than the active tab and the title.
8. **A business document never carries the logo.** The document belongs to the customer. Its state is a status chip with a
   word, as everywhere else, and not a stamp.
9. **The brand has one background: a stack of document lines.** Each thin line is a ledger line with one tab, in the curve
   of the active tab and of the "t". The next line is 22px lower and 30px to the right, so the tabs step down like files
   in a drawer. The lines have one color. They belong to sign-in, covers, the website, and cards. They never stand behind
   the logo or text, or on a business document. A work screen shows them in one place only: at the foot of a page that is
   truly empty, such as "Tidak ada yang menunggu Anda" or a list that never had a row. A search without results, a
   failure, a denied page, a loading page, and an empty card inside a page stay plain. The maintainer chose the drawing
   and the empty page; the other limits were delegated.

## Alternatives

- **Keep the framed "t" and change its color.** Little work, but a letter in a rounded square is what many products use.
- **A "t" formed by the gaps between four sheets.** Closest to the meaning of the name, but it read as an "E", which is
  the logo of ERPNext.
- **The name in Inter Tight.** It has none of the shapes of the symbol, and looks like any other title on the screen.
- **A weight of 18 or 25.** 18 looked light beside SAP. At 25 the openings of the "a" close at small sizes.
- **A weight of 19.5 or 20.5.** Both differ from 20 by about 0.1px at 18px high. The maintainer preferred the look of 20.
- **The name in full color in the top bar, 24px high.** Its sage would be decoration there, and it is louder than the
  active tab beside it.
- **A pattern of interlocking pieces of the "t".** The maintainer found that it looks like a toy: thick, round pieces that
  lock together read as a game of blocks.
- **One very large "t" as the background, or no background.** The first is a second logo on the same screen. The second
  leaves nothing but a color.
- **The symbol as a stamp on a posted document.** It repeats the status and puts the software's brand on the customer's
  paper.

## Consequences

- `#8FB3A5` belongs to the logo only. It is not a token for the interface.
- The application still shows the name as text in its earlier face. In the mockups, only the earlier background boards
  do.
- Whether the logo resembles a registered trademark was not checked. That is needed before it is used in public.

## Validation

The logo at weight 20 was rendered from 16px to 84px on light and dark, on sage at 56px, and beside the logos of SAP and
Odoo. The comparison with all six other logos used other weights.

## Implementation status

- [x] The files in `docs/design/tumaata/brand/`
- [x] The mockups
- [ ] The application: top bar, browser tab, and sign-in
