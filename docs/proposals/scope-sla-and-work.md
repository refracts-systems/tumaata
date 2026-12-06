# Proposal: Scope, Exceptions, SLA, and Work Ownership

> **Status:** Proposal, 5 December 2026. Nothing here is built, and nothing here is a current rule.
> The screen rules it serves are in
> [ADR-0162](../decisions/0162-keep-scope-per-tab-and-order-perlu-tindakan-by-ownership-and-urgency.md)
> and [`design-system.md`](../architecture/design-system.md).
>
> **Related:** [`./mockup-screens-backend.md`](./mockup-screens-backend.md) ·
> [`./s7-home.md`](./s7-home.md) ·
> [`../architecture/state-and-consistency.md`](../architecture/state-and-consistency.md) ·
> [`../architecture/financial-ledger.md`](../architecture/financial-ledger.md)

This page records the backend that the L1 to L6 mockups and ADR-0161/0162 would need. It is based on a
second review answering four briefs on 5 December 2026. Each section gives what already exists, the
proposed shape, and the open decisions. The schemas are sketches, not migrations. In all of them:

- every table carries `tenant_id`, and every key, unique constraint, and local foreign key includes
  it;
- new identities are UUIDv7;
- money is `numeric` with a currency code, instants are `timestamptz`, and book dates follow the
  legal entity's calendar;
- outbox, job, lease, and idempotency rules are those of
  [`state-and-consistency.md`](../architecture/state-and-consistency.md), and are not restated here.

## Conflicts with earlier decisions

These must be settled by the owner before any of this is built.

| Earlier decision | What the review proposes | Open question |
| --- | --- | --- |
| E3 age counts from the document date (`mockup-screens-backend.md`, 25 Nov) | Age counts from when the work became held; for an overdue invoice, from the due date | Which age does the highlight use? |
| E3's first version is one legal entity; no group or branch hierarchy over documents | Scope per tab over a group, entity, and unit tree | When does the group tree enter the roadmap? |
| E3 stages are counted by SQL in each owning module and joined in one read | A read projection owned by the board, fed from the outbox | Keep the direct read until a measured need, as AGENTS.md requires? |
| `situations` owns assignment and escalation for its situation types (ADR-0129) | A separate "Work" service owns every human assignment | Extend `situations`, or keep assignment in each source module? A general work service is close to the deferred process engine |
| The working calendar is per legal entity and counts whole working days (`situations/working-calendar.ts`) | Versioned calendars per contract, team, or office, counted in working seconds, with IANA zones | Is hour-level SLA needed before a service module exists? |

## 1. Scope: group, legal entity, unit

**Exists.** Legal entities and the accounting periods each block can filter by. A branch exists as
a party's branch and as an authorization scope kind. There is no group, no ownership, and no
consolidation.

**Proposed shape.**

```sql
scope_node(id, kind, display_name, legal_entity_id, functional_currency)
  -- kind: group | legal_entity | unit; a unit belongs to exactly one legal entity
structure_revision(id, recorded_at, supersedes_id, approved_by)
nav_edge(revision_id, parent_id, child_id, valid_during daterange)
nav_closure(revision_id, ancestor_id, descendant_id, depth, valid_during daterange)
ownership_edge(revision_id, investor_entity, investee_entity, economic_pct, voting_pct,
               valid_during daterange)
group_perimeter(revision_id, group_id, entity_id, valid_during daterange, method,
                effective_interest, decision_ref)
scope_grant(principal_id, capability, node_id, include_descendants, valid_during tstzrange)
```

- Dated relations are the source of truth. A versioned closure table answers "everything under this
  node on this date". Exclusion constraints stop overlapping ranges, and a recursive check stops
  cycles.
- Ownership never grants access.
- Authorization takes the current grants, not historical ones, evaluated per capability and metric,
  down to the unit or document. Aggregates count only the facts the caller may see. RLS stays
  defence in depth.
- Search proposes an identifier only. The owning service loads the document and authorizes it.
  Revoked results answer like a missing document.

**Group close ("Tutup buku grup").** Consolidation belongs to the ledger
([`financial-ledger.md`](../architecture/financial-ledger.md)), and nothing in it is active. The
review proposes:

- one list of blockers that can be worked in parallel: perimeter, entity packages, translation and
  rates, intercompany and eliminations, and final approval;
- a frozen input set for each report edition;
- a correction that publishes a new edition linked to the old one;
- a missing rate that marks the group figure incomplete and never fills it with zero or a stale
  rate.

The reporting framework (SAK, SAK EP, or IFRS) must be chosen per customer before any publication
rule.

**Open.** Whether several entities can be selected at once only in the comparison report (ADR-0162
says yes), and how historical structure is kept for prior-period reports.

## 2. Branch lines and the flow board

**Exists.** E3 stages derive from document states without a new state
(`mockup-screens-backend.md`). Situations cover receivables past due, bill mismatches, and stale
approvals.

**Proposed shape.**

- **Case or derived condition.** A fact that can be computed, such as past due with an open amount,
  is a derived condition. Work with an owner, a decision, evidence, or its own deadline is a case.
  Examples are a partial return, a price dispute, and a request to correct a closed period. A
  derived condition may open one case per episode through an idempotency key. Many such cases fit
  `situations` as new types.
- **Placement.** The owning module states the business state and the next action. A flow contract
  maps `(flow, action_kind, rules_version)` to a stage and a label. A return moves from Terkirim
  ("Terima 2 unit retur") to Ditagih ("Terbitkan nota kredit") to Lunas ("Bayar kembali Rp2 jt"),
  and keeps one case identifier throughout.
- **Counting.** A stack counts unique documents in its named unit. A branch line counts its own
  unit. A combined figure uses the union of document identifiers ("2 faktur terdampak · 3
  masalah"). Exposure is summed over the smallest relevant portion, so a disputed Rp2 jt inside a
  Rp10 jt overdue invoice is not added twice.
- **Highlight.** First by class: failed or critically late, then held past the stage threshold,
  then needs attention. Within a class:

  ```text
  age_ratio    = min(P90 age of open cases / stage age threshold, 3)
  impact_ratio = min(unique exposure / materiality threshold, 5)
  score        = age_ratio × impact_ratio
  ```

  With illustrative thresholds, 41 invoices past due (Rp1,2 M against Rp400 jt, 45 against 30 days)
  score 4.50. 8 deliveries without proof (Rp240 jt against Rp200 jt, 12 against 7 days) score 2.06.
  3 refunds (Rp12 jt against Rp50 jt, 5 against 3 days) score 0.40. When the impact is unknown, the
  line says "Dampak belum diketahui" and ranks by age.
- **Stability.** The highlight is evaluated every 15 minutes. It changes only when a challenger
  leads by 20% twice in a row, or at once when the class worsens, the case closes, or access is
  revoked. These are starting values.
- **Freshness.** Each source reports the position up to which its data is complete. The board shows
  the minimum over its required sources ("Data hingga 10.42 WIB").
- **Intercompany.** The seller's side shows in its Order-to-Cash and the buyer's side in its
  Procure-to-Pay. Only official consolidation eliminates.

**Open.** Whether the board needs its own projection (see the conflicts table). Whether return,
credit note, and refund cases belong in `situations` or in Sales, Billing, and Settlement.

## 3. SLA in working time

**Exists.** `situations` escalates by whole working days over a per-legal-entity calendar of
non-working days. There is no service-case module.

**Proposed shape.**

- **Calendar.** The customer contract picks the calendar when it promises service hours, then the
  team or office calendar, then the legal entity default. A calendar version holds an IANA zone
  (`Asia/Jakarta`, `Asia/Makassar`, `Asia/Jayapura`), weekly sessions, breaks, and per-date
  overrides. "2 hari kerja" needs a nominal day length, for example 480 minutes.
- **Pause.** Resolution may pause after a concrete request to the customer, with an actor, a reason,
  an outbound message reference, and a review time. A customer reply resumes the clock. Waiting on
  internal teams never pauses it. First response does not pause.
- **Changes.** A priority change closes the old segment and keeps the time used: 180 of 480 minutes
  under a new 240-minute target is 75%. Contract and calendar versions apply to new tickets. A
  breach that has happened stays in the audit trail.
- **Two clocks.** First response and resolution are separate clocks. The ticket shows the open one
  with the highest share.
- **Computation.** Compute the share when it is read. Store `due_at` and schedule jobs at 50%, 75%,
  and 100%, so escalation happens with no screen open. A job checks the clock revision before it
  records a transition, and a unique transition per threshold and cycle stops double escalation.
  Display rounds down; the raw value keeps ordering past 100%.
- **Monthly compliance.** Promises are counted in the month their deadline falls. A reopened ticket
  starts a new resolution cycle linked to the old one.

```sql
calendar_version(id, calendar_id, version, zone_iana, nominal_day_seconds, published_at)
weekly_window(calendar_version_id, weekday, local_start, local_end, end_day_offset)
calendar_override(calendar_version_id, local_date, closed, replacement_sessions, reason)
sla_policy_version(id, contract_ref, priority, metric, target_seconds, calendar_selector,
                   pause_rule, effective_during)
sla_clock(id, ticket_ref, cycle_no, metric, state, policy_version, calendar_version,
          target_seconds, accrued_seconds, anchor_at, due_at, finished_at, first_breached_at,
          revision)
sla_segment(clock_id, seq, mode, valid_during tstzrange, reason, actor, evidence_ref)
sla_transition(clock_id, cycle_no, threshold, occurred_at, clock_revision)
```

**Fixture.** WIB, Monday to Friday, 08.00–12.00 and 13.00–17.00, with Monday 7 December 2026 marked
closed in the fixture only. The target is two working days, or 960 minutes. A ticket opens on
Friday 4 December at 16.30 and is paused for Tuesday's whole session.

| Time (WIB) | Minutes used | Share |
| --- | --- | --- |
| Fri 4 Dec, 17.00 | 30 | 3%; deadline before the pause is Wed 9 Dec, 16.30 |
| Wed 9 Dec, 10.00 | 150 | 15% (15.625%) |
| Wed 9 Dec, 16.30 | 480 | 50% |
| Thu 10 Dec, 11.30 | 720 | 75%, escalates |
| Thu 10 Dec, 16.30 | 960 | 100%, breached if open |

**Open.** Whether hour-level calendars replace or extend the day-level one in `situations`, and
which module owns service cases.

## 4. Ordering and owning "Perlu tindakan"

**Exists.** `GET /approvals/requests`, `GET /situations`, `POST /situations/assign` (all or nothing,
up to 100, to a flow owner), and the situation inbox. There are no teams and no reporting lines
(`s7-home.md`).

**Proposed shape.**

- **Three separate facts.** The assignment target (person, team, role, or none), the current
  assignee (one person or none), and the permission to act (from authorization).
- **Claim.** A conditional update on an open item at the expected version with no assignee: one
  row changed means the claim won. The loser sees "Sudah diambil". A human claim lasts until it is
  released or closed; it is not a lease.
- **Delegation.** The limit is the intersection of the delegator's mandate, the delegate's own
  grant, and the delegation's cap. With Rp500 jt, Rp100 jt, and Rp200 jt, the delegate approves up
  to Rp100 jt. The audit trail records `acted_by`, `on_behalf_of`, the delegation, and the value
  evaluated.
- **Channels.**
  - "Perlu tindakan": an action the user may take now.
  - The bell: a material change with no second task.
  - "Rekap hari ini": information and finished work.

  Snoozing a personal reminder never hides critical work from the team.
- **Read model.** A projection owned by "Perlu tindakan", fed from the outbox of each source. The
  source module still decides. A command with a stale version gets the current state back and is
  not repeated.

```sql
assignment(work_id, source_ref, action_kind, episode_key, entity_id, unit_id, target_kind,
           target_id, assignee_id, state, version, claimed_at, closed_at)
delegation(id, from_user, to_user, capability, scope_id, effective_during tstzrange,
           max_amount, currency, reason, revoked_at)
inbox_item(work_id, source_ref, entity_id, unit_id, required_capability, assignee_id,
           target_kind, target_id, urgency_class, actionable_since, action_due_at, review_at,
           impact_amount, currency, source_version)
inbox_user_state(user_id, work_id, snoozed_until, snooze_reason, seen_version)
```

**Open.** Who owns `assignment` (see the conflicts table), where teams and coordinators come from,
and whether delegation belongs to authorization.

## Acceptance scenarios to keep

- **Partial scope.** A user sees three PTs, one of them only for Jakarta, and access is revoked
  while a board, an export, and a document tab are open. No subtotal, denominator, cache, or detail
  list leaks another entity.
- **Double count.** Invoice A is Rp10 jt and overdue, Rp2 jt of A is disputed, and invoice B is
  Rp4 jt and overdue. The line reads two invoices, three issues, and Rp14 jt of exposure.
- **SLA fixture.** The fixture above holds, as do the boundaries 49.99%, 50%, 74.99%, 75%, 99.99%,
  and 100%. With two workers and an expired lease, each threshold escalates at most once per cycle.
- **Claim race.** Two people claim the same item at the same version. One wins, each person sees
  one row, and one assignment event is written.
- **Stale action.** A payment settles an invoice while the collector acts from an old tab. The
  source refuses the action and returns the new state.
