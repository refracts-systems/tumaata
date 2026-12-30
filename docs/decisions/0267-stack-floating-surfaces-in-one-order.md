# ADR-0267: Stack Floating Surfaces in One Order

- Status: Accepted
- Implementation: Partial (the mockups)
- Date: 2026-12-28
- Compatible with: ADR-0142, ADR-0177, ADR-0256, ADR-0266
- Supersedes: None
- Superseded by: None
- Changes: `docs/design/DESIGN.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The fields: [`./0266-let-a-field-know-the-work-it-belongs-to.md`](./0266-let-a-field-know-the-work-it-belongs-to.md)
> - The mockups: [`../design/tumaata/README.md`](../design/tumaata/README.md)

## Context

In a window of 760 px, the calendar of a field was cut off by the action bar at the bottom, and its area got a second
scrollbar. The calendar was a child of an area that scrolls, and such an area cuts everything inside it. A higher
`z-index` cannot repair that. The mockups already use sixteen different `z-index` values between 1 and 60.

ADR-0177 says which surfaces float. It does not say which one may cover another, or where it opens.

## Decision

1. **There are five layers,** from the bottom: the sheet, what sticks to it (bars, spine, table header), choices (calendar,
   list, menu, tooltip), dialogs and drawers, and messages.
2. **Choices, dialogs, and messages use the top layer of the browser.** No area that scrolls can cut them. What opens later is
   above what opened it, so a calendar in a dialog needs no number.
3. **A choice may cover the action bar, and never its own field.** It is open for a moment, and the person needs to see the
   value that is changing. A message never covers a button of the bar.
4. **A choice takes the first place where it fits:** below the field, above it, wider with its two parts side by side, or
   beside the field. If it fits nowhere, it opens on the larger side and scrolls inside.
5. **It keeps that place while it is open.** It moves with the page, and it chooses again only when the window changes or the
   content no longer fits. It closes when its field scrolls out of sight.
6. **On a phone, a calendar or a list of months is a sheet from the bottom** with a button "Selesai", and the field scrolls
   to stay visible above it. Suggestions while typing stay at the field, because the keyboard covers the bottom.
7. **One choice is open at a time.** Escape closes only the highest layer, and the focus returns to what opened it.

## Alternatives

- **A scale of `z-index` values.** It orders surfaces, but an area that scrolls still cuts them.
- **Let the bar move away.** The total and the action would disappear while a person changes the value behind them.
- **Always scroll inside a small calendar.** It fits everywhere, and hides the due date that it is meant to show.
- **Always open a dialog.** Nothing is cut, but it covers the field and is slow for something used all day.

## Consequences

- ui-sdk has a popover that finds a side. Our component adds the wide form, the place beside the field, and the sheet.
- The browser must support the `popover` attribute. Current versions of the main browsers do.
- Old mockups keep their `z-index` values until their fields or menus are replaced.
- The keys and the use of each surface are in ADR-0268.

## Implementation status

- [x] The board `PR-L-urutan-tampil` and the date field of `E23-catat-tagihan`
- [x] The menus of the top bar and the lists and calendars of the other mockups. On a phone they were covered by the
  navigation rail and cut at the edge of the screen
- [x] The dialogs and command windows of 15 mockups. `E9` and `E17` show several states side by side in frames, so their
  dialogs stay in the frame
- [ ] The application, from January 2027
