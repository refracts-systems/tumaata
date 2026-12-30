# ADR-0252: Leave Open Pages to Browser Tabs

- Status: Accepted
- Implementation: Not built (decided and drawn in the mockups)
- Date: 2026-12-28
- Compatible with: ADR-0161, ADR-0165, ADR-0253
- Amends: ADR-0159 (decision 2, the tab row), ADR-0162 (decision 1, what a tab is), ADR-0163 (decisions 1 to 3 and 5, the tab row), ADR-0177 (decision 2, when a tab joins the sheet), ADR-0250 (decisions 4 and 5, "Tab" on a phone)
- Supersedes: None
- Superseded by: None
- Changes: `docs/design/DESIGN.md`, `docs/architecture/design-system.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The tab row: [`./0159-adopt-a-spine-and-open-document-tabs-in-the-shell.md`](./0159-adopt-a-spine-and-open-document-tabs-in-the-shell.md)
> - How it recovers: [`./0163-keep-open-tabs-recoverable-and-skeletons-within-scope.md`](./0163-keep-open-tabs-recoverable-and-skeletons-within-scope.md)

## Context

ADR-0159 gave the shell its own row of open-document tabs and did not say why the tabs of the browser are not enough. The
maintainer asked this on 2026-12-28. The browser already opens, orders, restores, and closes pages, and a second row of tabs
repeats that work in 44px of height on every screen.

Large systems differ, according to their documentation. SAP Fiori opens a page in place, leaves other pages to browser tabs,
and has tabs of its own only for several objects that a person chose together. Business Central uses browser tabs named after
the record. Service consoles such as Salesforce and Microsoft Copilot Service keep their own tabs, for agents who handle
several customers at once.

One task remains that browser tabs do poorly: to pick a few documents from a list and go through them side by side.

## Decision

The maintainer accepted the playable mockup on 2026-12-28.

1. **A page opens in place.** Every page has its own address, and every link to a page is a real link, so a middle click or
   Ctrl+click opens it in a browser tab. Back and Forward follow the pages visited.
2. **The browser tab is named after the page,** with the document number first, such as "INV/2026/01120 · tumaata".
3. **The shell has no daily tab row.** The sheet starts directly under the top bar.
4. **"Buka bersama" opens a set.** A person selects two to twelve documents in a list and presses "Buka bersama (n)". Only
   then a row of tabs stands above the sheet, with those documents and "Kembali ke" with the name of the list. The set ends
   when the last tab is closed or the person goes back or elsewhere.
5. **The concave corner means one thing:** a document in an open set. Nothing else in the shell uses that shape.
6. **Scope belongs to a page.** What ADR-0162 says about a tab holds for a page. The address carries the scope, so a second
   browser tab keeps its own.
7. **Unsaved work stays visible.** The rules of ADR-0163 decision 3 hold for the tabs of a set. On a page without a set the
   state stands beside the title, and leaving or closing the page with unsaved changes warns first.
8. **On a phone "Tab" shows only while a set is open.** Otherwise the bottom row has "Alur", "Cari", and "Buat".

ADR-0163 decisions 4 and 6 to 8 do not change.

## Alternatives

- **Keep the row on every screen.** It repeats the browser and costs height where the tables are dense.
- **No tabs at all.** Going through five chosen invoices would take five trips to the list or five browser tabs.
- **Browser tabs for a set as well.** Browsers block a page that opens several tabs from one click.

## Consequences

- Each table gains a row of height on every screen.
- Each page needs a complete address with its scope and filters. Without it a second browser tab shows something else.
- An installed application window has no browser tabs. There a link opens in place or in a new window.
- State shared between browser tabs, such as a sign-out or a change of role, must reach each of them.

## Implementation status

- [x] The mockup: `E20-buka-bersama` on the canvas, which can be clicked
- [x] The other mockups: only `E9-keadaan-tab`, which draws the open set, has a row
- [ ] The application: the shell is not built yet (ADR-0159)
