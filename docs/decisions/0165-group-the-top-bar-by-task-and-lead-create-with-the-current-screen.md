# ADR-0165: Group the Top Bar by Task and Lead Create with the Current Screen

- Status: Accepted
- Date: 2026-12-06
- Implementation: Not built (decided and drawn in the mockups)
- Amends: ADR-0159 (point 1, each top-bar item is its own white surface)
- Compatible with: ADR-0158, ADR-0161, ADR-0162
- Supersedes: None
- Amended by: ADR-0177 (points 1 and 2, the bar has no group surfaces and a gap replaces the rule)
- Superseded by: None
- Changes: `docs/architecture/design-system.md`, `docs/design/DESIGN.md`,
  `docs/design/tumaata/README.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Design system: [`../architecture/design-system.md`](../architecture/design-system.md)
> - Maintainer references: [`../design/DESIGN.md`](../design/DESIGN.md)
> - Shell: [`./0159-adopt-a-spine-and-open-document-tabs-in-the-shell.md`](./0159-adopt-a-spine-and-open-document-tabs-in-the-shell.md)
> - Scope per tab: [`./0162-keep-scope-per-tab-and-order-perlu-tindakan-by-ownership-and-urgency.md`](./0162-keep-scope-per-tab-and-order-perlu-tindakan-by-ownership-and-urgency.md)

## Context

ADR-0159 gave every top-bar item its own white surface. On every screen that puts five boxes of
five different shapes at the top: search, Create, scope and period, notifications, and the account.
The eye reads five competing things, while the three on the right are one context. The maintainer
asked for calm separators that reduce the density of a page.

Two boards on page 0 of the design canvas, drawn on 6 December 2026, compare the options:

- `DS-header` draws the current bar and three alternatives on the same screen in light and dark:
  one bar with hairlines, two groups, and no surface at all.
- `DS-header-erp` compares the top bars of SAP Fiori, Odoo, Dynamics 365 Finance, Business Central,
  NetSuite, and Xero, from their public documentation.

Those systems split on Create. NetSuite and Xero keep one Create menu in the header on every screen,
limited by role. Fiori, Odoo, Dynamics 365, and Business Central put "New" on the page, next to the
list it fills. Odoo and Dynamics 365 put a company picker in the header that holds for the whole
session.

## Decision

1. The top bar keeps the contents and order of ADR-0159 on two surfaces. The work group holds the
   search and command field (Ctrl K) and Create and takes the free width. The context group holds
   the current tab's scope and period, notifications, and the account. The product name stands on
   the page background before them.
2. Inside a group, a 1px rule 20px tall separates items with different jobs, and a middle dot joins
   items that read as one phrase: "PT Abadi Sentosa · Jakarta · Des 2026".
3. The account shows as an avatar; the name and role are in its menu and its accessible name. The
   period shows its state only when it is not open, as in "Des 2026 · Ditutup".
4. Create keeps one label, "+ Buat", and one place on every screen. Its menu lists first the
   document the current screen is about, then the role's short list, then "Lainnya lewat Ctrl K".
   It starts new documents only. A document made from another, such as "Buat faktur dari
   DO/2026/00981", is started on the source document's screen. The legal entity follows ADR-0162
   point 4.
5. No other item joins the top bar. Settings stay in the spine, and help is in the account menu and
   in Ctrl K.

## Alternatives Considered

- **Keep one surface per item.** Rejected: it is the density this decision removes.
- **One bar with hairlines.** The calmest option and the second choice, but scope then sits between
  buttons and no longer reads apart from the actions it governs.
- **No surface, separators only.** The lightest option, but search and Create stop looking like
  controls without hover and focus.
- **Create on the page only, as in Odoo and Dynamics 365.** Rejected: design-system.md requires
  Create in the top bar, and the bar should not change between screens.
- **One fixed Create list, as in NetSuite and Xero.** Rejected: its first choice would not match the
  work on the current screen.
- **A company picker that holds for the session.** Rejected by ADR-0162: scope belongs to a tab, and
  a session-wide picker silently changes the other open tabs.

## Consequences

- The top bar goes from five surfaces to two, with no content removed and every control still at
  least 44px tall.
- The shell's top bar and Create menu change to match; until they do, the application shows the
  earlier bar.
- What shortens first at narrow widths is not yet drawn. The expected rule is that the entity name
  truncates before the period, the period and a closed state never truncate, and the full scope is
  in the tooltip; it is decided with the 1280px and 390px drawings.

## Implementation status

Compared with the code on 2026-12-25.

- [ ] The shell of the application still has the earlier top bar. It belongs to the new screens
