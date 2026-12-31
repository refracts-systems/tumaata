# ADR-0283: Let Settings Take the Place of the Flows in the Spine

- Status: Accepted
- Implementation: Not built (drawn in the mockups; the application follows from January 2027)
- Date: 2026-12-31
- Amends: ADR-0168 (decision 1, the one exception), ADR-0248 (decision 3, the list of settings keeps its width), ADR-0251
  (decision 1, what settings open)
- Compatible with: ADR-0161, ADR-0253, ADR-0277, ADR-0282
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0284 (decision 1, data with more than four lists may replace the flows too)
- Changes: `docs/architecture/design-system.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The spine: [`./0168-keep-the-spine-in-the-employee-frame-and-group-it-past-seven-flows.md`](./0168-keep-the-spine-in-the-employee-frame-and-group-it-past-seven-flows.md)
> - Stages in the spine: [`./0251-open-the-stages-of-a-flow-inside-the-spine.md`](./0251-open-the-stages-of-a-flow-inside-the-spine.md)
> - Icons: [`./0282-give-each-meaning-one-icon.md`](./0282-give-each-meaning-one-icon.md)

## Context

Settings had two menus side by side: the spine and a list of settings. At a screen width of 1280px, 744px was left for the
content, and the table of users was 66px too wide for it. Four ways to end this were drawn and measured on the canvas.

ADR-0168 asks every workspace to keep the flows in the spine. Its reason is that a person who loses the spine loses the way
back. Settings can answer that reason in another way.

## Decision

The maintainer chose this form on 2026-12-31.

1. **While settings are open, the spine lists the settings and not the flows.** There is one menu, and the content uses the
   whole sheet. This is the only place that may replace the flows.
2. **"Perlu tindakan" stays at the top,** with its count. Search in the top bar stays too, so a flow is one search away.
3. **A line under it leads back and names its target,** such as "Kembali ke Faktur":
   - The target is the last page before settings, with its filter and its scroll position. For one document it is the number.
   - Moving inside settings does not change the target.
   - Settings opened from a link or in a new tab have no such page, so the line says "Ke beranda".
4. **Groups have an icon, fold, and scroll on their own.** The top part does not move. The marked item is always in view.
5. **The list has a search field.** It also finds everyday words, so "NPWP" finds "Perusahaan". Enter opens the first result.
6. **The list keeps the full width of 216px,** also for a person who narrows the spine, because settings need their names.
   After the way back, the spine has the width that the person chose.
7. **On a phone the list is a page,** and each part has "Semua pengaturan" at the top.
8. **A page belongs to settings when it changes a rule.** The price list is daily work with hundreds of rows, so it keeps
   the flows. Settings only link to it, with an arrow that says it leaves.
9. **A part that needs its own division uses tabs over the content,** as the kinds of document do in custom fields. It does
   not get a second menu at the side.

## Alternatives

| Form | Width of the content at 1280px | Why not |
| --- | --- | --- |
| Two menus, as before | 744px | The table of users does not fit |
| The spine narrows to icons | 872px | Still two menus, and a screen changes a width that belongs to the person |
| Settings open inside the spine, under their name | 1,008px | Grows with every flow and group; about 1,330px high with seven flows (computed) |
| A page with an index | 1,008px | About 2 clicks to a part, where the others need 1 to 1.5 |
| The settings replace the flows (chosen) | 1,008px | |

## Consequences

- From settings, another flow needs one step more: the way back, "Perlu tindakan", or search. The counts of the flows are
  not visible there.
- The application must remember the last page before settings for each tab of the browser.
- The form was tried with 19 and 40 parts at three widths. It was not tried with people yet.

## Implementation status

- [x] The mockups `E11`, `E11c`, `E13`, `E15`, `E16b`, and `E18`; `E14` keeps the flows
- [ ] The application, from January 2027
