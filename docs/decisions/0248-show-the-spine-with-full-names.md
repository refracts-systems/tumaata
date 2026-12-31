# ADR-0248: Show the Spine with Full Names

- Status: Accepted
- Implementation: Not built (decided and drawn in the mockups)
- Date: 2026-12-28
- Compatible with: ADR-0161, ADR-0165, ADR-0177, ADR-0246
- Amends: ADR-0159 (decision 3, the width of the spine), ADR-0168 (decision 1, who narrows it)
- Amended by: ADR-0253 (decisions 1 to 3, 216px and an 88px rail with icons), ADR-0283
  (decision 3, the list of settings keeps its width)
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/design-system.md`, `docs/design/DESIGN.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The logo: [`./0246-draw-the-name-as-the-logo.md`](./0246-draw-the-name-as-the-logo.md)
> - The spine: [`./0159-adopt-a-spine-and-open-document-tabs-in-the-shell.md`](./0159-adopt-a-spine-and-open-document-tabs-in-the-shell.md)

## Context

The spine was a narrow rail by default, with short names such as "O→K" and "B→B". A new person has to learn them, and
the logo does not fit above them: at its smallest size of 18px high the name is 112px wide, and the column was 104px.

The maintainer compared four top bars on a 1440px invoice screen: the full name over a wider column, the symbol in a dark
tile, the company name in the place of the logo, and one row that joins the tabs and the bar. The maintainer chose the
first.

## Decision

The maintainer chose the full name and the wide column on 2026-12-28. Decision 3 was delegated.

1. **The spine is 184px wide and shows full names,** each with its open count on the right.
2. **The logo is the full name, 20px high, in dark sage,** above the spine. It starts at the same x as the names of the flows
   (28px). Search, tabs, and the sheet start together at the next edge (184px).
3. **Only the person narrows the spine,** to a 104px rail with the short names and the "t" symbol. The choice holds for
   all tabs. A screen does not narrow it by itself.

The phone does not change: the spine sits behind one toggle. The short name of a flow stays required (ADR-0168), because
the rail uses it.

## Alternatives

- **The symbol alone over the 104px column.** The maintainer rejected it on the board.
- **The symbol in a dark tile.** It becomes the darkest point on the screen and competes with the title.
- **The company name in place of the logo.** Clear in a group, but search leaves the edge it shares with the tabs.
- **One row for tabs and bar.** The sheet gains 52px of height, but four or five tabs fill the row.
- **A screen that needs width narrows the spine,** as ADR-0168 said. The sheet and the tabs would then move sideways each
  time a person changes tabs.

## Consequences

- The sheet loses 80px of width. In the mockups no text is cut off at 1440px, but some text wraps, and in the flow
  settings (E4) the drawing scrolls sideways.
- A flow name must fit in the column. A name that is too long is cut with an ellipsis and read out in full.

- Beside other systems the frame is not the smallest. SAP's web components set the shell bar to 52px and the side navigation
  to 256px, or 64px when collapsed; here the bar and the tabs take 104px and the spine 184px, or 104px. The canvas board
  `LG-Bar-atas-ERP` draws seven systems with the same invoice.

## Implementation status

- [x] The mockups
- [ ] The application: the shell is not built yet (ADR-0159)
