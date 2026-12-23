# Durable Execution Architecture

> **Status:** Canonical
>
> **Related documents**
>
> - Messaging: [`./pgque-messaging.md`](./pgque-messaging.md)
> - State and consistency: [`./state-and-consistency.md`](./state-and-consistency.md)
> - Financial ledger: [`./financial-ledger.md`](./financial-ledger.md)
> - Process Studio semantics: [`./process-studio.md`](./process-studio.md)
> - Capability release and runtime governance:
>   [`../decisions/0020-adopt-capability-release-and-runtime-governance.md`](../decisions/archive/0020-adopt-capability-release-and-runtime-governance.md)
> - Active runtime: [`./architecture-spec-v4.md`](./architecture-spec-v4.md)
> - Async ADR:
>   [`../decisions/0004-separate-events-jobs-and-workflows.md`](../decisions/0004-separate-events-jobs-and-workflows.md)
> - Lease capability and fencing generation:
>   [`../decisions/0052-separate-lease-capability-and-fencing-generation.md`](../decisions/0052-separate-lease-capability-and-fencing-generation.md)
> - Per-job lease-generation invariants:
>   [`../decisions/0053-clarify-per-job-lease-generation-invariants.md`](../decisions/0053-clarify-per-job-lease-generation-invariants.md)
> - Fencing and idempotency identities:
>   [`../decisions/0054-keep-fencing-and-idempotency-identities-orthogonal.md`](../decisions/0054-keep-fencing-and-idempotency-identities-orthogonal.md)
> - Explicit fence scopes for shared job streams:
>   [`../decisions/0055-use-explicit-fence-scopes-for-shared-job-streams.md`](../decisions/0055-use-explicit-fence-scopes-for-shared-job-streams.md)

## Decision

tumaata uses different primitives for different semantics:

```text
Direct PostgreSQL transaction
-> synchronous business invariants

PgQue
-> durable event stream and fan-out

Job table
-> leased, scheduled, prioritized work

Lease semantics
-> random capability token for possession checks; monotonic generation for stale-writer fencing

pg_durable
-> checkpointed multi-step workflow
```

Effect fibers are not durable. A Stateful Entity Runtime owns selected active entity state and
serialization; it does not replace checkpointed multi-step workflow execution or durable
accepted-work semantics. TigerBeetle-backed financial operations use the financial-ledger protocol:
PostgreSQL intent, deterministic submission, engine outcome, projection, and reconciliation. They
must not be disguised as one direct PostgreSQL transaction.

## Compatibility Gate

`pg_durable` may become the workflow engine only after it:

- supports PostgreSQL 19;
- passes load and crash-recovery tests;
- provides observable workflow state;
- demonstrates safe migration and upgrade behavior.

Until then, a compatibility job layer remains available. The first bounded implementation uses the
`erp/modules/process` coordination owner and its PostgreSQL workflow-run and job tables, plus the
Messaging-owned transactional event outbox and consumer receipts. It does not claim that a worker or
`pg_durable` is authoritative. PgQue is accepted as the default event delivery but not built; its rules
and production gate are in [`pgque-messaging.md`](./pgque-messaging.md).

A job's random lease token is an opaque capability checked by equality. It is not a formal fencing
proof. A side effect that can outlive a lease must use a monotonic lease generation at the actual
mutation boundary; the fenced resource stores its own highest accepted generation and rejects lower
values. The generation is monotonic for one fence scope, never resets while that scope exists, and is not
globally ordered across different scopes. A job row records the generation allocated for its current
acquisition. Checking the token only when completing the job is insufficient. Generation proves freshness, not logical operation identity; idempotency keys
must independently control replay and duplicate suppression. The capability-versus-fencing decision
is owned by [ADR-0052](../decisions/0052-separate-lease-capability-and-fencing-generation.md), its
invariants by [ADR-0053](../decisions/0053-clarify-per-job-lease-generation-invariants.md), and the
identity separation by [ADR-0054](../decisions/0054-keep-fencing-and-idempotency-identities-orthogonal.md).

Job timing uses one clock, the database's. Whether a job is due (`scheduled_at`) and whether a lease has
run out (`lease_until`) are decided in SQL with `now()`, and a lease is extended from `now()`, never from a
host's clock. Hosts do not share a clock: with a host clock, one running ahead could take a lease another
host still holds, and one running behind could miss a job that is due. Fencing keeps such a duplicate
run from corrupting data, but not from happening. A failed job is rescheduled with a delay
(`retryAfterMs`), and the database computes `scheduled_at` as `now()` plus that delay, so no caller
sends an instant. The financial reconcile job takes its delay from the instant Accounting stored for the next
attempt, which Accounting computes from its host clock; that one source of host-clock skew remains, and it
affects only when the retry runs. Audit timestamps (`updated_at`, workflow `completed_at`, event `occurred_at`) are not scheduling inputs.
Rule tests: `erp/modules/process/tests/jobs.postgres.test.ts` (a host ten minutes ahead cannot take a held
lease; a host an hour behind still sees a due job).
Decision: [ADR-0126](../decisions/0126-decide-job-timing-with-the-database-clock.md).

`ProcessService.completeFencedJob` additionally locks the scope counter and rejects a generation
superseded by another job in that scope. To protect a PostgreSQL mutation, the resource owner must
call it inside the same database transaction, validate the returned job's identity and scope, and
enforce its own durable fencing and idempotency rules before commit. A standalone completion call
does not fence a later transaction or an external side effect.

`ProcessService.lockFencedJob` checks the active lease and scope generation while holding their
database locks without completing the job. It fails when called outside a `Database.withTransaction`
scope; the resource owner must validate the returned job and perform its fenced mutation in that
same transaction. Committing that mutation cannot prevent an external call by an old worker after
its lease expires, so external submission still needs its own uncertainty and recovery protocol.

`ProcessService.getJobSummary` is an internal owner-facing lookup scoped by tenant and job ID. It
excludes payload and lease capabilities; callers enforce their own authorization and verify that
the returned job belongs to the expected owner and scope before exposing its status.

An evaluation-only exception to terminal job state permits a recorded invoice preflight recovery
to return the matching `manual_recovery` generation to pending. Process retains attempt counts and
an immutable job-generation record; Communication authorizes the request and verifies its delivery
inside the same transaction. The resume service requires the Communication-owned evidence port,
which checks the immutable receipt, actor, owner permissions and still-queued delivery against the
locked job. Process also checks all required permissions itself. The port is composed as a trusted
runtime dependency; substituting an arbitrary implementation is not authorization evidence. Other
terminal transitions remain forbidden. See
[ADR-0151](../decisions/0151-resume-invoice-preflight-jobs.md).

## Direct Transaction Examples

- post an invoice on the PostgreSQL profile;
- reserve stock;
- allocate a payment on its decided owner/profile;
- close a fiscal period;
- assign a critical role.

TigerBeetle-backed financial posting is a durable accepted-work protocol rather than a direct
PostgreSQL transaction; its exact scope is owned by [`financial-ledger.md`](./financial-ledger.md).

These operations must complete atomically before success is returned.

## Durable Workflow Examples

- tenant provisioning;
- month-end closing;
- bulk import;
- payment settlement;
- approval with timers;
- multi-step external integration.

## Workflow Requirements

Each workflow must define:

- idempotency key;
- step boundaries;
- retry policy;
- timeout policy;
- compensating action when applicable;
- observable progress;
- cancellation semantics;
- audit correlation.

A workflow must not replace a local transaction invariant.

The runtime must persist step state, execution context, idempotency keys, retry state, unknown
external outcomes, compensation progress, and manual-recovery state. Detailed Process Studio
release, promotion, authority, and observability semantics are governed by
[`../decisions/0020-adopt-capability-release-and-runtime-governance.md`](../decisions/archive/0020-adopt-capability-release-and-runtime-governance.md).

Typed action/event catalogs, Process IR, definition versioning, static validation, and compensation
semantics are owned by [`process-studio.md`](./process-studio.md). The durable engine must preserve
those semantics without becoming their source of truth.
