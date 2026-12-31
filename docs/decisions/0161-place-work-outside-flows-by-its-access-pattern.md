# ADR-0161: Place Work Outside Flows by Its Access Pattern

- Status: Accepted
- Date: 2026-12-05
- Implementation: Not built (decided and drawn in the mockups)
- Amends: ADR-0159 (what the spine may list)
- Compatible with: ADR-0158, ADR-0160
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0162 (the example in decision 6), ADR-0251 (decision 1, stages are listed under their flow),
  ADR-0284 (decision 1, the spine also has a row for data)
- Changes: `docs/architecture/design-system.md`, `docs/design/DESIGN.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Current rules: [`../architecture/design-system.md`](../architecture/design-system.md)
> - Mockups: [`../design/tumaata/README.md`](../design/tumaata/README.md)

## Context

ADR-0159 gives the shell a spine organised by flow (Order ke kas, Beli ke bayar, Pembukuan) rather
than by module. Page 4 of the design canvas then drew approvals, situations, the group, lots and
serials, and the helpdesk. None of them is a step in a flow, so the canvas added a "Kendali" group
to the spine. That group was a module menu under another name: the spine mixed flows, books, and
modules, and a user could no longer guess where a screen lives.

Exceptions raise the same question. Returns, credit notes, partial deliveries, unmatched receipts,
and corrections to a closed period run backwards or sideways from a flow. As separate flows they
would fill the spine; left out, the flow board misreads the state. A paid stage looks healthy
while refunds are still owed.

The flow board also treated the tallest stack as the bottleneck. A paid stage that is tall because
work was done is a result, not a blockage.

The maintainer chose to keep the flow spine and to place everything else by how people reach it
(5 December 2026).

## Decision

1. The spine lists flows and books only. A flow belongs in a role's spine when it has an end
   result, someone is responsible for bringing work there, and that person opens it again and again
   to pick the next piece of work. Monthly work, such as a period close, qualifies.
2. Work that waits for a person appears in "Perlu tindakan". Its full lists and history, such as
   all approvals and all situations including resolved ones, have fixed addresses reached from
   "Perlu tindakan" and from search, also when the user's queue is empty.
3. Scope is chosen in the top bar: legal entity, unit, or group. Consolidation work has its own
   place under the books, "Tutup buku grup". It lists what still blocks the group report and keeps
   the combined total before elimination apart from the consolidated result.
4. Lot and serial tracking is a property of receipt and delivery documents. One serial's history is
   a page reached from search, so someone who holds only a serial number can trace it to the
   customer.
5. A workspace that belongs to one role, such as service cases, is in that role's spine only.
6. An exception is not a new flow. It links to the document it came from and appears as one branch
   line under the stage where someone must act. The line opens its own cases; for example, "3 of
   240 waiting for a refund · Rp 12 jt" under the paid stage.
7. The flow board highlights what is held, for how long, and with what effect, not the tallest
   stack. Its headline is a sentence about the held work.

## Consequences

- The "Kendali" group is removed from page 4. Approvals and situations open from "Perlu tindakan",
  the group becomes a scope and a close workspace, lots and serials open from search, and the
  helpdesk sits in the service role's spine. Page 3's A5 already showed that last pattern.
- E3 (Pantau alur) shows one branch line per stage and highlights by age and value. The paid stage
  can be the tallest without being highlighted.
- The day recap ("Rekap hari ini") and the period close stay distinct: one is a person's day, the
  other is a period for an entity or the group.
- This is a design recommendation, not a tested result. Task-based tests should check that people
  find a paid invoice that still owes a refund, last month's approvals, and the reason the group
  report cannot be issued. If one core role repeatedly starts most of its work from the same
  register, a mixed spine is reconsidered.

## Implementation status

Compared with the code on 2026-12-25.

- [ ] The shell of the application still has the earlier top bar. It belongs to the new screens
