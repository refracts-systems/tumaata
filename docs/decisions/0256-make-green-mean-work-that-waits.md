# ADR-0256: Make Green Mean Work That Waits

- Status: Accepted
- Implementation: Not built (decided and drawn in the mockups)
- Date: 2026-12-28
- Compatible with: ADR-0177, ADR-0252, ADR-0253, ADR-0254
- Amends: None
- Amended by: ADR-0273 (decision 5, the height of a table row)
- Supersedes: None
- Superseded by: None
- Changes: `docs/design/DESIGN.md`, `docs/architecture/design-system.md`, `docs/design/tumaata/tokens.json`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The task card and pop-ups: [`./0254-open-every-task-down-to-its-document.md`](./0254-open-every-task-down-to-its-document.md)
> - The colors of flows: [`./0253-group-the-spine-by-flow-color.md`](./0253-show-flow-names-on-the-spine.md)

## Context

The main button was black, `#1C1C1E`. So were the text, the chosen filter, a finished step, the avatar, and the selection
bar. The button a person had to press looked like things they only had to read. A new color alone would not fix that, because
the other black shapes would still look like buttons. Buttons in every row of a dense table also cost height: 12 rows fit
on a 1440 by 1000 screen instead of 20.

The maintainer compared black with green, and three places for the buttons, on 2026-12-28.

## Decision

1. **A filled green button, `#2A6F5A`, means that this work waits for the person.** There is at most one per decision, and
   none when nothing waits. Hover is `#225C4A`. The dark theme keeps light sage, `#B9D3C8`.
2. **What a person may do but does not have to is gray,** or white with a thin line on a gray surface: open, create, export,
   try again, and suggestions nobody assigned. The state of the document decides, not the name of the button. "Buat faktur
   pajak dari struk" is gray, and turns green when the customer asked for the tax invoice.
3. **Reject and delete have a clear outline and the height of the main button.** They name the result, such as "Hapus 3
   baris". No button is red, because red means late or failed.
4. **Black is for reading.** A chosen filter is light sage `#DCE8E3` with a check, a finished step is gray with a check, and
   an avatar is gray. The small count on the bell is the only black shape, and it cannot be pressed.
5. **A table has one bar below it for its actions,** not buttons in its rows. The bar follows the active row or the checked
   rows and repeats the name and the amount. The main button is at the far right. Rows are 44px tall; a person can choose
   32px, but never on a touch screen. A list whose rows each need a different action, such as "Perlu tindakan", keeps its
   buttons in the rows.
6. **A document with a difference is opened before it can be approved,** and several documents use "Periksa N", never
   "Setujui N".

## Alternatives

- **Keep black.** The strongest contrast, but it is also the color of the text and of every marker.
- **The dark sage of the logo, `#3E574F`.** Too close to the text color to stand out.
- **Only change the button color.** The other black shapes would still look like buttons.
- **Buttons in the active row.** Three more rows fit, but the buttons move with every row, and several rows need a bar anyway.

## Consequences

- White text on `#2A6F5A` has a contrast of 5.97. The green is close to the sage card, so on that card the button sits on a
  white row.
- With the bar, 17 rows of 32px fit on that screen instead of 20. The eye moves from the row to the bar, so the bar repeats
  what is decided.
- The green is not used for a flow, a status, or decoration. A flow with this color would need another one.

## Implementation status

- [x] The mockups: the rules in `DS-tombol`, with `E2` and `E21` to try, and every screen of pages 1 and 2
- [ ] The application, from January 2027
