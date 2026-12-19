# S7 Role Home: Stage 0

> **Status:** Proposal. Records what the S7 canvas needs against `main` at `d844fcf4`. It decides
> nothing by itself.
>
> **Related:** [`../design/DESIGN.md`](../design/DESIGN.md) ·
> [ADR-0127](../decisions/archive/0127-adopt-the-kontainer-visual-language.md) ·
> [ADR-0142](../decisions/0142-adopt-ui-sdk-tailwind-and-cn-for-the-web-ui-foundation.md)

## Target

Page "1 · Beranda per peran (S7)", artboard `ShellPeran.dc.html`, of the design canvas
(`fb80d2c5-ee87-4c60-b2cb-b33b27769464`), version `1795915912-ee55`. The first role built is
finance staff. The "Status backend" markers in that version are out of date: they show situations,
escalation, and follow (G-08 to G-10) as new, and the backend has them.

## Stages

0. This document. 1. ADR-0142 foundation. 2. Components. 3. Shell. 4. Finance staff home.
1. Flow owner and executive homes. 6. Work screens (E). 7. Canvas 4 screens. 8. Later screens.

Each stage is its own pull request.

## ADR-0142 step 0: component mapping

| tumaata file                                                                                                                                                                                                                                                                                                   | After the move                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `primitives/dialog.tsx`                                                                                                                                                                                                                                                                                        | ui-sdk Dialog                                                         |
| `patterns/confirm-dialog.tsx`                                                                                                                                                                                                                                                                                  | ui-sdk Dialog; Alert Dialog is a later behavior change                |
| `primitives/action-menu.tsx`, `action-menu-context.ts`                                                                                                                                                                                                                                                         | ui-sdk Menu; the context stays tumaata's                              |
| `primitives/tabs.tsx`                                                                                                                                                                                                                                                                                          | ui-sdk Tabs                                                           |
| `patterns/command-palette.tsx`                                                                                                                                                                                                                                                                                 | Own list on the tumaata Dialog; ui-sdk Command may be evaluated later |
| `primitives/party-field.tsx`                                                                                                                                                                                                                                                                                   | Native `<select>` during the move; a Combobox is a separate change    |
| `primitives/button.tsx`, `input.tsx`, `select.tsx`, `money-field.tsx`, `quantity-field.tsx`                                                                                                                                                                                                                    | Native elements; restyle only                                         |
| `primitives/badge.tsx`, `type-tag.tsx`, `reference.tsx`, `form.tsx`, `form-field.tsx`                                                                                                                                                                                                                          | No library; restyle only                                              |
| `patterns/approval.tsx`, `approval-composition.tsx`, `bulk-operation.tsx`, `command-surface.tsx`, `data-table.tsx`, `document-flow.tsx`, `entity-workspace.tsx`, `exception-investigation.tsx`, `filter-bar.tsx`, `master-detail.tsx`, `operational-workspace.tsx`, `tumaata-virtual-list.tsx`, `settings.tsx` | No library; restyle only                                              |

The ui-sdk parts named are from its component list; their behavior against tumaata's tests is not
yet verified.

## S7 blocks against the backend

"Exists" means a contract and an HTTP route exist. Nothing here was exercised on a running server.

| Block                                       | Source                                                       | Gap                                                                                                                     |
| ------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Needs action: approvals                     | `GET /approvals/requests`, decision route                    | No document number or party on a request. A decision cannot be undone, so the mockup's "undo decision" has no backend   |
| Needs action and "situations with no owner" | `GET /situations`, `POST /situations/assign`                 | No document number or party; no "ignore" action                                                                         |
| Watch flows                                 | `GET /documents/pipeline`                                    | Counts and oldest date only; no value per stage                                                                         |
| Insight cards                               | `GET /insights/kpis`                                         | Six fixed KPIs. DSO, margin by branch, and stock-out forecast in the mockup have no source                              |
| Notifications                               | `GET /situations/inbox`                                      | Situation events only                                                                                                   |
| Follow a flow                               | `/situations/follows`                                        | A followed flow is a situation type, not a business flow such as Order to cash                                          |
| Team card and queue                         | `GET /situations` by owner                                   | No team or reporting line, so who is in the team is unknown                                                             |
| Entity and period                           | Legal entity query in the web app; `GET /accounting/periods` | Not checked whether every block accepts both                                                                            |
| Ctrl K: find a document                     | `GET /documents/lookup`                                      | Exact number only                                                                                                       |
| Pinned, followed activity, document tabs    | None found                                                   | Document tabs can be client state; the other two need a decision                                                        |
| Per-case suggestion with an action          | `POST /situations/next-steps`, `POST /situations/assign`     | Fixed rules (ADR-0178): one screen to open per type, no person named. Model suggestions proposed in ADR-0145. Drawn; dismiss and undo have no backend |
| Send reminder to customers                  | Communication service only                                   | Not mounted in the runtime or HTTP                                                                                      |

## Decisions needed before stage 3

1. **What a role is.** Decided on 2026-11-29: the home is derived from capabilities and followed
   flows, a user may override it, and there is no role table
   ([ADR-0147](../decisions/0147-derive-the-role-home-and-let-users-override-it.md)).
2. **AI suggestions.** Decided on 2026-11-29: write the ADR first
   ([ADR-0145](../decisions/0145-suggest-a-next-action-for-one-situation.md), Proposed). S7 goes on
   without the block and draws no inert control.
3. **Radius, density, and label case.** Dialog radius 8px and 44px controls were decided on
   2026-11-29 ([ADR-0146](../decisions/archive/0146-adopt-44px-controls-and-8px-dialog-radius.md)), not yet
   built; label case is in
   [ADR-0143](../decisions/archive/0143-finalize-kontainer-typography.md). The rest of the density question
   (text size scale and row padding) is open.

## Not covered

The E screens and canvas 4 artboards were not read one by one. Arketipe boards A1 to A7 are test
cases for the same screens, not separate builds. antislop and the Emil skills were not loaded,
because this stage builds no screen.
