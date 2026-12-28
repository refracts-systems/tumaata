# ADR-0247: Set Titles in Rubik and Text in Golos Text

- Status: Accepted
- Implementation: Partial
- Date: 2026-12-28
- Compatible with: ADR-0158, ADR-0175, ADR-0246
- Amends: ADR-0236 (decision 10, the typeface)
- Supersedes: None
- Superseded by: None
- Changes: `docs/design/DESIGN.md`, `docs/design/tumaata/README.md`, `docs/design/tumaata/tokens.json`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The logo: [`./0246-draw-the-name-as-the-logo.md`](./0246-draw-the-name-as-the-logo.md)
> - Design rules: [`../design/DESIGN.md`](../design/DESIGN.md)

## Context

The mockups used Inter Tight for titles and Inter for all other text. Two things spoke against that:

- The logo has heavy, square letters with round corners (ADR-0246). Nothing else on the screen had that shape.
- Inter draws a capital "I" and a small "l" almost alike. In an ERP that matters in codes ("PLT-I10") and in names
  ("PT Ilham Illahi").

## Decision

The maintainer decided on 2026-12-28.

1. **Rubik for titles, the top bar, and tabs.** Its square, round-cornered letters are the closest to the logo among the
   faces that stay calm in a work screen.
2. **Golos Text for all other text, data, and buttons.** Its "l" has a tail, so it is not read as an "I".
3. **Numbers use tabular numerals** in both faces. The published Golos Text (2.005) has a fault there: 2, 3, 5, 6, 8, and
   9 are up to 6% narrower than the other digits. The application therefore ships a copy of the font in which every
   tabular digit has the same width, and a test measures it.
4. **No italic.** Golos Text has none, and a slanted copy made by the browser is not used. Emphasis is weight 600.
5. **A column of names gets about 10px more** than Inter needed at 13px, because Golos Text is about 2% wider.
6. **Printed documents do not change.** Their faces are a choice of the template (ADR-0175) and of the layout engine.

## Alternatives

- **Keep Inter Tight and Inter.** No work, and very readable, but it gives the product no character of its own.
- **Inter with its alternative letters.** The full Inter file can draw a clear "I" and "l". Titles would still not match
  the logo.
- **Rubik for everything.** The most compact in a table, but its "I" and "l" are alike too, and a full screen of it is
  heavy.
- **Golos Text for everything.** The calmest, but its link to the logo is weaker.
- **Exo 2.** The closest to the logo, but it looks like a game.

## Consequences

- A long title takes about 11% more width, so some wrap to a second line at 34px.
- Rubik draws a capital "O" and a zero almost alike. A document number in a tab is still read by its place ("SO/2026/…"),
  and the same number in the table is in Golos Text.
- The mockups load Golos Text from Google Fonts, so a column of amounts in them can be uneven by up to 5px at 14px.
- The name in the top bar is 18px instead of 20px, so that it keeps its width beside the search field.
- The application loads two families, as before. Both are under the SIL Open Font License 1.1, and their license files
  go to `licenses/fonts/` with the application change.

## Validation

- One invoice list with 19 rows and 9 columns at 13px, with the same content in each option. Golos Text cut off 3 of 19
  customer names in a column sized for Inter; Rubik and Inter cut off none.
- The 41 changed boards were rendered at their default state before and after. No text is newly cut off or runs out of
  its box. Other states and phone widths were not compared.
- A copy of Golos Text at weight 400 with equal digit widths was made and measured. Every tabular digit was 0.62em.

## Implementation status

- [x] `DESIGN.md`, `tokens.json`, and the mockups
- [ ] The application, from January 2027, with the corrected digits of Golos Text
