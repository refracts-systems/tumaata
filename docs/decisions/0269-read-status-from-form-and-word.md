# ADR-0269: Read Status From Form and Word, and Say Why First

- Status: Accepted
- Implementation: Partial (the mockups)
- Date: 2026-12-29
- Compatible with: ADR-0246, ADR-0266, ADR-0267, ADR-0268
- Amended by: ADR-0274 (seven meanings, one amber, and the place of a message)
- Supersedes: None
- Superseded by: None
- Changes: `docs/design/DESIGN.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The fields: [`./0266-let-a-field-know-the-work-it-belongs-to.md`](./0266-let-a-field-know-the-work-it-belongs-to.md)
> - The mockups: [`../design/tumaata/README.md`](../design/tumaata/README.md)

## Context

The list mockups showed each status in a colored box. With ten rows there were ten boxes, and green, amber, and red had
the same weight, so the one row with a problem did not stand out. Amber meant "held" on one screen and "open" on another.
A document chain showed which documents exist, but not where the quantity went missing.

## Decision

1. **A status is a form and a word,** without a colored box. It also says who or since when: "Menunggu Sari W., 2 hari".
2. **Color is for what needs attention.** Amber: held, close to a limit, or possibly wrong. Red: late or failed. Waiting,
   open, running, and done are neutral.
3. **A priority is not a status.** It has its own sign and stays neutral, also when it is high.
4. **The detail starts with one sentence that says why,** such as "Ditahan karena ditagih 40, diterima 38."
5. **A document chain shows the quantity or the amount at each step.** The break is visible in the numbers.
6. **A closed group still names its problem:** "3 tagihan, 1 ditahan". Its total stays visible.
7. **Tabs split one object, at most five.** Things that a person compares are not split over two tabs.
8. **A meter is for a limit, progress is for work.** A meter has marks at 50% and 75%. Progress counts items, and when it
   stops, it says what is finished and what is not.
9. **A long list loads more rows.** The count and the total are always for all rows, not for the loaded ones.
10. **No colored stripe at the side of a card or a group.** A type is written in its tag. The status chip that ADR-0246
    names is now this form and word.
11. **One click looks, a double click opens.** One click shows the detail beside the list. A double click or Enter opens the
    document with all its parts on one page, and Escape goes back to the same row. A visible button does the same. A double
    click on a group closes or opens it once.
12. **A row can be let go.** Escape in the list, "Tutup" in the detail, or a click on the empty part of the list clears the
    active row. A second click on the row does not, because it is the start of a double click. The space of the detail then
    shows the totals per status, and a supplier row shows its own totals. The panel never closes, so the rows do not move.

## Alternatives

- **Keep the boxes in softer colors.** They still give each row the same weight.
- **Color the whole row.** It hides the selected row, and it says nothing without color vision.
- **Only words.** They are exact, but slower to scan than a word with a form.

## Consequences

- Problems stand out in a long list, and the list reads the same without color.
- A new status must choose one of the forms. If none fits, the board changes first.

## Implementation status

- [x] The board `PR-6-membaca`, in four languages, light and dark, and at the width of a phone
- [x] The status of the list mockups, and the side stripes of all active mockups
- [x] The width of all active mockups at 390 px: a table becomes one card per row, and each value keeps its column name
- [x] No text on top of other text in the active mockups, at 390 and 1440 px, at the start and after each button, tab, or field is used, and no reviewer tool that floats over the page
- [x] Rules 11 and 12 in the lists with a detail: L2, L6, L7, and E8
- [ ] The application, from January 2027
