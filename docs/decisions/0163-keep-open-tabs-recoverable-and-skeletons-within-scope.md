# ADR-0163: Keep Open Tabs Recoverable and Skeletons Within Scope

- Status: Accepted
- Date: 2026-12-05
- Implementation: Not built (decided and drawn in the mockups)
- Amends: ADR-0159 (decision 2, the tab row), ADR-0160 (decision 6, where shapes are kept)
- Amended by: ADR-0250 (decision 2, on a phone the tabs are a list in the bottom row), ADR-0252 (decisions 1 to 3 and 5,
  tabs only for documents opened together), ADR-0280 (decision 7, no shape is kept)
- Compatible with: ADR-0158, ADR-0161, ADR-0162
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/design-system.md`, `docs/architecture/skeleton.md`, `docs/design/DESIGN.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Shell rules: [`../architecture/design-system.md`](../architecture/design-system.md)
> - Skeleton rules: [`../architecture/skeleton.md`](../architecture/skeleton.md)
> - Tab state, drafts, and sessions: [`../proposals/open-tabs-and-drafts.md`](../proposals/open-tabs-and-drafts.md)
> - Task test plan: [`../proposals/task-test-work-placement.md`](../proposals/task-test-work-placement.md)

## Context

ADR-0159 added a row of open-document tabs, and ADR-0162 gave each tab its own scope. Neither said
what happens when a tab closes, when the row no longer fits, when a browser has two windows, or
when access to an open document is withdrawn.

ADR-0160 keeps remembered skeleton shapes in `localStorage` and clears them on sign-out and entity
switch. With a scope per tab there is no single entity switch: two tabs can show two legal entities
at once. A stored shape also shows how many rows another scope had, and outlives the session that
was allowed to see it. Loading placeholders that reuse the previous query's data can show one legal
entity's figures under another's name.

A second review answered briefs on open tabs, Skullet in Solid 2, and a task test on 5 December
2026. It found that `skullet@0.0.3` exports no Solid adapter and that the proposed upstream Solid
wrapper is not released. The maintainer accepted the screen rules below and asked that state
storage, drafts, and the test plan stay proposals.

## Decision

1. **The tab row recovers.** "Perlu tindakan" is always the first tab and cannot be closed. One
   document opens in one tab, whichever scope it was opened from. Closing the current tab goes to
   the tab it was opened from if that is still open, then to the tab used last, then to "Perlu
   tindakan". The browser's Back and Forward follow the pages actually visited.
2. **A row that does not fit folds.** When the tabs no longer fit, at 390px or under zoom, the row
   shows the current tab and a button "Tab terbuka (n)" that opens the full list. Opening a
   thirteenth tab offers "Kelola tab"; no tab is ever closed without the user.
3. **Unsaved work is visible.** A tab with changes the server has not acknowledged reads "Belum
   tersimpan", "Menyimpan…", or "Berubah di jendela lain". Closing such a tab first tries to save;
   if saving fails, the tab stays open and offers "Kembali mengedit", "Coba simpan", or "Buang
   perubahan lokal", each saying what follows. Ctrl+S saves a draft and never issues a document.
4. **Withdrawn access empties the tab.** When the application learns that access to an open
   document is gone, the tab shows "Dokumen tidak tersedia" and drops the old title, figures, and
   remembered shape. An announcement after such a tab closes never names the document.
5. **The last scope is remembered.** The scope last chosen is offered again in the next session.
   The tab row itself belongs to one browser window. A new device starts with "Perlu tindakan".
6. **A skeleton appears only when it helps.** A region becomes busy as soon as a foreground read
   with no permitted content starts, but the skeleton is drawn only after a short delay, 120ms to
   begin with. A read that finishes sooner shows its result with no skeleton.
7. **A skeleton never carries another scope.** Shapes are kept in memory only, keyed by tenant,
   user, scope, view, width, and language, and are dropped on sign-out, a permission change, or a
   tenant change. A view whose scope changes clears the old content before the first frame of the
   new one. Query placeholder data from another scope or document is never shown, also not as a
   skeleton's source. This replaces ADR-0160 decision 6.
8. **Focus leaves before a region locks.** Before a region becomes `inert`, focus inside it moves to
   a stable control or heading outside it, and returns only if that control still exists and the
   user has not moved focus meanwhile.

## Consequences

- `skeleton.md` drops `forgetShapes()` on an entity switch and the `localStorage` store. If the
  adapter cannot turn off Skullet's own storage, it does not activate.
- The adapter is tumaata's own, over Skullet's vanilla `Reveal`, until an upstream Solid wrapper is
  released and passes the same tests.
- Where the tab row and the last scope are stored, how drafts autosave, and how two windows learn of
  each other's changes are open in the proposal; nothing there is a current rule.
- The fold point, the soft limit of 12 tabs, and the 120ms delay are starting values for testing.
- `apps/web/src/app/shell.tsx` still differs from ADR-0159, and this widens the same difference.

## Implementation status

Compared with the code on 2026-12-25.

- [ ] The shell of the application still has the earlier top bar. It belongs to the new screens
