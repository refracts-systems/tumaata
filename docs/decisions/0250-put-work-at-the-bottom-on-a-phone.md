# ADR-0250: Put Work at the Bottom on a Phone

- Status: Accepted
- Implementation: Not built (decided and drawn in the mockups)
- Date: 2026-12-28
- Compatible with: ADR-0159, ADR-0162, ADR-0248, ADR-0249
- Amends: ADR-0177 (decision 5, the two rows on a phone), ADR-0163 (decision 2, where the folded tabs stand)
- Amended by: ADR-0252 (decisions 4 and 5, "Tab" only while a set is open)
- Supersedes: None
- Superseded by: None
- Changes: `docs/design/DESIGN.md`, `docs/architecture/design-system.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The frame: [`./0177-draw-the-frame-as-one-plane-and-the-work-as-one-sheet.md`](./0177-draw-the-frame-as-one-plane-and-the-work-as-one-sheet.md)
> - The customer's logo: [`./0249-show-the-customer-logo-in-the-shell.md`](./0249-show-the-customer-logo-in-the-shell.md)

## Context

ADR-0177 gave the phone two rows at the top. With the full name as the logo, the bar broke into three rows, cut "PT Abadi
Sentosa" to "PT Abadi S…", and showed "Ctrl K" on a device without that key. The tab row came under it. The maintainer
called the drawing very bad on 2026-12-28.

## Decision

The maintainer rejected the old form. The new one was delegated.

1. **The top is one row of context, 60px high:** the logo's short form, the scope, notifications, and the account.
2. **The scope has two lines.** The company stands on the first line, the branch and the period on the second. The company
   truncates first. The period and an unusual state never do.
3. **The logo is the "t",** or the customer's square logo when there is one (ADR-0249). It opens "Perlu tindakan".
4. **The bottom is one row of work, 64px high:** "Alur", "Cari", "Tab" with the number of open tabs, and "Buat". Each has an
   icon and a word. No shortcut key is shown.
5. **"Alur", "Tab", and "Buat" open a sheet from the bottom.** "Alur" has the content of the spine with full names and
   counts. "Tab" lists the open tabs and closes them. "Buat" has the menu of ADR-0165. "Cari" opens the search full screen.
6. **The bottom row hides while the keyboard is open.** The buttons that decide on a document stand just above the row.

The two groups are those of ADR-0165, work and context. Only their place changes.

## Alternatives

- **Repair the two rows at the top.** Search and Create stay out of reach of the thumb, and the bar with the tabs takes three
  rows of a small screen.
- **"Perlu tindakan" as a fifth item.** The name is too long for a fifth of the width. The logo and both lists open it.
- **A floating "+" button.** It covers the last row of a list.

## Consequences

- Content gets one row more than before.
- The phone and the desktop place the same items differently, so the shell needs two layouts of one set of items.
- `DS-header-final` shows the new form. The phone rules inside the other mockups still draw the old one.

## Implementation status

- [x] The mockup: `DS-header-final`
- [ ] The phone width of the other mockups
- [ ] The application: the shell is not built yet (ADR-0159)
