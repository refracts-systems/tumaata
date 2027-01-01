# ADR-0253: Group the Spine by Flow Color

- Status: Accepted
- Implementation: Not built (decided and drawn in the mockups)
- Date: 2026-12-28
- Compatible with: ADR-0077, ADR-0159, ADR-0161, ADR-0252
- Amends: ADR-0168 (decision 4, the short name), ADR-0177 (decision 1, surfaces in the spine), ADR-0248 (decisions 1 to 3, the widths and the rail), ADR-0251 (decisions 3, 6, and 7, the marked item, the color, and the rail)
- Amended by: ADR-0295 (a flow made by a tenant chooses one of the five colors and its icon), ADR-0275 (the color values of Beli ke bayar and of every other flow), ADR-0284 (decision 8, data in the
  group at the bottom)
- Supersedes: None
- Superseded by: None
- Changes: `docs/design/DESIGN.md`, `docs/architecture/design-system.md`, `docs/design/tumaata/tokens.json`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The stages: [`./0251-open-the-stages-of-a-flow-inside-the-spine.md`](./0251-open-the-stages-of-a-flow-inside-the-spine.md)
> - Its width: [`./0248-show-the-spine-with-full-names.md`](./0248-show-the-spine-with-full-names.md)

## Context

ADR-0251 took the colored cards out of the spine and left a 6px dot beside each stage. In a playable home screen the
result was hard to read: the names of stages and flows started at one edge, so nothing showed which stages belong together.
The maintainer accepted a calmer spine on 2026-12-28 on one condition: the color stays, because it groups.

## Decision

1. **Each flow is one tinted group.** The tint holds the name of the flow and its stages, open or closed, in the wide spine
   and on the rail. A flow keeps its color everywhere. The tint is the only surface on the frame besides the marked item and
   the search field.
2. **Color never stands alone.** Each group has its icon and its name, so the spine can be read without color. No other item
   in the spine has a tint.
3. **The marked item is one pill in a darker step of the flow's own color,** with dark semibold text, inside the tint when it
   is a stage. When the stages are not visible, the pill is on the flow. An item outside the flows is marked in gray
   `#D2D3D9`. The colors are fixed values, not a blend mode, so the contrast of the text is known: at least 10:1, and 7.9:1 in the dark theme. The dots and the line between them are gone.
4. **Stages are indented** to the names of the flows and lighter than them.
5. **The spine is 216px wide, and 88px as a rail.** The rail shows an icon above one short word of at most ten characters,
   such as "Order" or "Beli". This word replaces the short name of two to four characters. It stays unique in the tenant.
6. **The rail shows a count only on "Perlu tindakan".** The other counts stand in the floating menu with the stages.
7. **One button changes the width.** It stands at the very bottom of the spine, under "Pengaturan", on one line with the name
   of the role. On the rail it stands alone in the same place. The line stays in view when the list of flows is long. The top
   bar does not have it. Only the person presses it (ADR-0248).
8. **Work is on top, settings at the bottom.** "Perlu tindakan", the flows, and added applications come first. The flow
   board, flow settings, and settings are a lighter group at the bottom. Search is only in the top bar.

| Flow             | Tint      | Marked    | Icon      |
| ---------------- | --------- | --------- | --------- |
| Order ke kas     | `#DCE8E3` | `#B7CFC4` | `#3E574F` |
| Beli ke bayar    | `#FAE3D8` | `#F1C3AD` | `#A34A24` |
| Persediaan       | `#DCE8F6` | `#B6CFEA` | `#3A6594` |
| Pembukuan        | `#F4F4F6` | `#D9DADF` | `#5F5F67` |
| Every other flow | `#E8E3F3` | `#CFC5E6` | `#5F5190` |

In the dark theme the text on the marked item is `#F1F4F2`, and an item outside the flows is marked in `#38433E`:

| Flow             | Tint      | Marked    | Icon      |
| ---------------- | --------- | --------- | --------- |
| Order ke kas     | `#22332C` | `#35504A` | `#8FB3A5` |
| Beli ke bayar    | `#38281F` | `#5A3B2B` | `#F2A17E` |
| Persediaan       | `#212F3E` | `#33495F` | `#9CC0E6` |
| Pembukuan        | `#252B28` | `#3C4541` | `#B9C2BE` |
| Every other flow | `#2D2838` | `#483F5E` | `#C3B6E8` |

## Alternatives

- **No color, only indentation.** Calm, but the maintainer wants the color, because it shows the groups.
- **A tint on the open flow only.** The color would move as a person works and could not be learned.
- **A white pill.** It breaks the color of the group, and white already means the sheet and the search field.
- **The full color of the flow with white text.** It is the strongest point on the screen and competes with the main button.
- **The button in the top bar.** The top bar holds work and context. The button changes the spine, so it stands there.
- **The button at the top of the spine.** It is used rarely, and there it pushes the work down.
- **The button above "Pantau alur".** The name of the role then reads as the heading of that group.
- **A blend mode or a filter.** It also changes the text and gives another result on each tint.
- **The concave corner in the spine.** It is the shape of an open document (ADR-0252), and around a whole flow it breaks the
  outline of the sheet.

## Consequences

- The sheet loses 32px of width beside the wide spine and gains 16px beside the rail.
- A flow that a tenant makes needs an icon and a short word. It takes the violet that every flow outside the four shares,
  and the icon and the name tell those flows apart.

## Implementation status

- [x] The mockup: `E20-buka-bersama` on the canvas, which can be clicked
- [x] The other mockups: every screen with a spine, and the boards of the design system
- [ ] The phone sheet "Alur" with its stages
- [ ] The application: the shell is not built yet (ADR-0159)
