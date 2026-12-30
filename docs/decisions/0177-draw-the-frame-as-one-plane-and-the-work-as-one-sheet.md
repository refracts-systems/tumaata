# ADR-0177: Draw the Frame as One Plane and the Work as One Sheet

- Status: Accepted
- Date: 2026-12-15
- Implementation: Not built (decided and drawn in the mockups)
- Amends: ADR-0165 (points 1 and 2, the two top-bar surfaces and the 20px rule)
- Amended by: ADR-0250 (point 5, the bar on a phone), ADR-0252 (point 2, a tab joins the sheet only in an open set),
  ADR-0253 (point 1, one tint per flow in the spine), ADR-0272 (the radius of the sheet)
- Compatible with: ADR-0158, ADR-0159, ADR-0162, ADR-0168
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/design-system.md`, `docs/design/DESIGN.md`,
  `docs/design/tumaata/README.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Design system: [`../architecture/design-system.md`](../architecture/design-system.md)
> - Maintainer references: [`../design/DESIGN.md`](../design/DESIGN.md)
> - Top bar: [`./0165-group-the-top-bar-by-task-and-lead-create-with-the-current-screen.md`](./0165-group-the-top-bar-by-task-and-lead-create-with-the-current-screen.md)

## Context

The frame of ADR-0159 draws every part as a white surface with the same radius and shadow on the
same grey page: the two top-bar groups of ADR-0165, the spine, a screen's own section list, and the
content. The parts stand at one height, so the eye cannot tell the application frame from the work,
and the active tab is cut off from its page by a gap. The maintainer found the screens flat and
tiring for this reason.

Two boards on page 0 of the design canvas, drawn on 15 December 2026, compare the options:

- `DS-lapisan` draws the same settings screen three ways, in light and dark: the current cards, two
  layers, and two layers with a darker spine. The maintainer chose two layers.
- `DS-header-lapisan` redraws the top bar on the two-layer frame: ADR-0165 as it is, the bar as part
  of the frame, and the bar with the scope moved to the tab row. The maintainer chose the bar as part
  of the frame.

## Decision

1. A screen has three layers. Layer 0 is the frame: the top bar, the tab row, and the spine, drawn
   as one plane in the frame color, with no surfaces and no shadow. Layer 1 is the sheet: the current
   tab's page, one white surface with a 16px radius and almost no shadow. Layer 2 floats over both:
   the command palette, dialogs, menus, pickers, and toasts, and only this layer casts a clear shadow.
2. The active tab joins the top edge of the sheet with concave corners, so the tab reads as the
   sheet's own. A screen's own navigation, such as the settings section list, is a column inside the
   sheet behind a hairline, not a second surface.
3. The top bar keeps the contents, order, phrases, and Create menu of ADR-0165 but has no group
   surfaces. The product name stands in the spine's column, so the search field, the tabs, and the
   sheet start on one left edge. The search field is the only white control on the frame, because
   it takes typing; the other items are quiet buttons that show a background on hover, focus, or
   while their menu is open. A wide gap separates the work items from the context items, and the
   20px rule is dropped.
4. The current spine item takes the sheet's color instead of a dark fill.
5. Where the bar is narrow, the entity name truncates first with the full scope in its tooltip; the
   period and an unusual state never truncate. On a phone the bar has two rows: the product name,
   scope, notifications, and account, then "Alur", search, and Create. Controls and tabs stay at
   least 44px tall.

## Alternatives Considered

- **Keep every part a card.** Rejected: it is the flatness this decision removes.
- **Two layers with a darker spine.** Close, but it adds one more grey to keep in two themes for a
  difference the spacing already makes.
- **Keep the two top-bar groups of ADR-0165 on the new frame.** Rejected: the groups become two
  cards that compete with the sheet.
- **Move the scope to the end of the tab row.** It shows that scope belongs to a tab (ADR-0162), but
  the tab row loses width and Create no longer sits next to the scope that decides where a document
  is issued.

## Consequences

- Every screen mockup is redrawn on the new frame; until it is, `DS-lapisan` and
  `DS-header-lapisan` are the reference for the frame and the top bar, and `DS-header-final` stays
  the reference for the Create menu and the context states.
- Screens that place several white surfaces side by side turn them into sections of one sheet,
  separated by space or a hairline.
- `apps/web/src/app/shell.tsx` already differs from ADR-0159; the shell built to close that
  difference uses this frame.
- The 1280px and 390px rule left open by ADR-0165 is settled by point 5.

## Implementation status

Compared with the code on 2026-12-25.

- [ ] The shell of the application still has the earlier top bar. It belongs to the new screens
