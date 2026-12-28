# ADR-0162: Keep Scope per Tab and Order "Perlu tindakan" by Ownership and Urgency

- Status: Accepted
- Date: 2026-12-05
- Implementation: Not built (decided and drawn in the mockups)
- Amends: ADR-0159 (decision 1, the entity in the top bar), ADR-0161 (the example in decision 6)
- Compatible with: ADR-0158, ADR-0160
- Amended by: ADR-0252 (decision 1, scope belongs to a page)
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/design-system.md`, `docs/design/DESIGN.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Current rules: [`../architecture/design-system.md`](../architecture/design-system.md)
> - Backend proposal: [`../proposals/scope-sla-and-work.md`](../proposals/scope-sla-and-work.md)

## Context

ADR-0161 made the legal entity, unit, or group a scope chosen in the top bar. It did not say what
the scope belongs to. One scope for the whole session breaks down with open-document tabs. Opening
a PT Maju Niaga invoice from search while watching Jakarta would either switch the board behind the
user's back or show the invoice under the wrong name. Creating a document while the scope is the
group leaves the issuing entity unstated, and that mistake is expensive to correct.

"Perlu tindakan" collects approvals, situations, service cases, overdue invoices, and close tasks.
None of these mockups had a rule for ordering items whose sizes are in different units, or for
separating one person's work from a team's.

ADR-0161 decision 6 uses "3 of 240 waiting for a refund" under the paid stage as its example. A
refund opened for an invoice paid last month is not one of this month's 240. A ratio whose two
sides come from different populations misstates the share.

Brief answers from a second review, 5 December 2026, informed this ADR. The maintainer accepted
the screen rules and asked that the backend parts stay a proposal.

## Decision

1. **Scope belongs to a tab.** Each list, board, and "Perlu tindakan" tab keeps one scope: one
   group, one legal entity, or one unit. The top bar shows the scope of the current tab. A new tab
   inherits the scope of the tab it was opened from. The last choice is remembered for the next
   session. A document tab shows the legal entity (and unit) that owns the document. Opening it
   does not change the scope of the tab it came from. The period stays as ADR-0159 has it.
2. **Comparing entities is a separate view.** Comparing several legal entities is a report tab
   titled with its set, for example "3 PT dipilih". It shows a figure per entity and names every
   subtotal. It never changes the scope of another tab.
3. **A partial scope says so.** When the user may see only part of a scope, the scope reads "Grup
   Maju · cakupan terbatas". Totals name their population: "Subtotal 3 dari 14 PT" when the size
   of the group may be known, "Subtotal cakupan Anda" otherwise. A node whose existence is
   protected is hidden. A known node the user cannot open is disabled with a reason.
4. **Create asks for the entity at group level.** "+ Buat" from a legal entity or unit fills that
   entity in visibly. From a group or a comparison it asks for the legal entity first, every time,
   also when only one is allowed. The entity is fixed once the first draft is saved. "Salin ke
   draf baru" corrects a wrong choice.
5. **"Perlu tindakan" groups work by ownership.** "Ditugaskan ke saya", "Dapat saya ambil", and,
   for a coordinator, "Perlu pemilik". An item that reaches a person through two roles shows once.
6. **Urgency classes order the work.** Within each group, the classes are, in order:
   - critical (a failure, or a breached commitment);
   - past its action due date;
   - needs action now;
   - scheduled;
   - no due date.

   Within a class, items are ordered by the action's due time, then by how long they have been
   actionable. Money, counts, and SLA percentages explain each row and do not compete in one
   score. An amount changes a class only through an approved business policy.
7. **The sage card holds one chosen action and says why.** It picks the best class across the
   groups, preferring the user's own work, then team work that can be claimed. It stays on the
   same item for a short hold, unless the item is done, claimed by someone else, out of scope, no
   longer permitted, or a more urgent class appears. Its button is "Ambil kasus" for team work and
   opens the document for the user's own.
8. **Work finished elsewhere changes in place.** A row whose work was finished by another event
   reads, for example, "Selesai · pembayaran diterima 10.42", and its action is disabled. Focus,
   scroll position, and the order of the other rows stay. The row leaves when the user leaves the
   list or chooses "Muat perubahan".
9. **A ratio compares like with like.** A figure such as "3 dari 240" is allowed only when both
   sides share the same scope, period, cohort, and permission. Otherwise the line counts the open
   cases alone ("3 refund terbuka") and names the earlier period ("1 dari periode sebelumnya"). This
   replaces the example in ADR-0161 decision 6.

## Consequences

- The top bar's entity control becomes the current tab's scope. `apps/web/src/app/shell.tsx`
  already differs from the shell of ADR-0159, and this widens the same difference.
- The S7 home, E3 (Pantau alur), 4.4 (Tutup buku grup), and 4.6 (Kasus layanan) mockups change to
  show these rules.
- Ownership groups need a claim and an unassigned queue. The `situations` module already assigns
  and escalates; whether it grows into the owner of all assignments, or each source module keeps
  its own, is open in the backend proposal.
- The hold time of the sage card and the urgency thresholds are starting values for testing, not
  measured ones.
- If people repeatedly lose track of which scope a tab shows, one scope per session is
  reconsidered.

## Implementation status

Compared with the code on 2026-12-25.

- [ ] The shell of the application still has the earlier top bar. It belongs to the new screens
