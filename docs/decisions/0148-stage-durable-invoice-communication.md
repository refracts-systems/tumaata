# ADR-0148: Stage Durable Invoice Communication

- Status: Accepted
- Date: 2026-12-01
- Implementation: Partial (in evaluation only)
- Implemented in: `98130da8` (2026-12-03), `d7cda8fb` (2026-12-04)
- Amends: ADR-0138 (durability limited to the attempt log)
- Compatible with: ADR-0082, ADR-0110, ADR-0122
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0155 (staging evidence)
- Changes: `docs/architecture/communication.md`, `docs/architecture/durable-execution.md`

> **Related documents**
>
> - Communication architecture: [`../architecture/communication.md`](../architecture/communication.md)
> - Invoice rendering gates: [`../architecture/document-rendering.md`](../architecture/document-rendering.md#12-activation-gates)
> - Events and jobs: [`../architecture/pgque-messaging.md`](../architecture/pgque-messaging.md)
> - Invoice communication sequence: [`../roadmap/README.md`](../roadmap/README.md#invoice-communication-sequence)

## Context

The existing Communication slice keeps intents, prepared content, recipient snapshots, and logical
status in process memory. ADR-0138 makes only its append-only attempt log durable. A restart can
therefore retain an attempt but lose the message and its idempotency state. Sending before appending
also leaves no durable record of an in-flight call if the provider accepts and the process dies.

ADR-0110 selects manual-first invoice email, while ADR-0122 keeps the invoice renderer and customer
email inactive until the rendering gates pass. A durable Communication slice can be developed and
tested without sending customer mail or composing the evaluation renderer into production.

## Decision

1. **Communication owns its state.** Extend its existing PostgreSQL schema for tenant-scoped intent,
   logical communication, recipient snapshot, prepared email, immutable artifact reference, and
   dispatch state. Billing continues to own the invoice and its stored PDF. Communication accesses
   an authorized Billing contract; it never writes Billing tables or regenerates an issued PDF.
2. **Freeze what was reviewed.** An authorized preview binds sender, resolved recipients, content,
   document artifact identity and checksum to a versioned communication artifact. Send names that
   artifact and fails if it is no longer the approved version. Enforce tenant-scoped keys and reject
   the same idempotency key with conflicting inputs at the database boundary.
3. **Commit intake and work atomically.** A manual request creates or reuses its intent and any
   preparation work through an authorized, idempotent PostgreSQL transaction. It does not authorize
   submission: only a separate authorized send of the previewed artifact enqueues delivery. When an
   automatic source event is later enabled, use the existing Messaging consumer boundary so the
   local effect and receipt commit together. Use the existing durable job contract; do not introduce
   another queue. Neither path invokes the renderer or SMTP inside the business transaction.
4. **Persist dispatch ownership before submission.** Before an SMTP call, commit a unique logical
   delivery and in-flight attempt identity, bound to the job's current lease and fencing generation.
   A stale worker cannot commit a state transition. Store the eventual normalized outcome and append
   the completed attempt evidence transactionally; preserve ADR-0138's append-only log rather than
   updating an attempt row. A crash or lost response after submission leaves an unresolved outcome.
5. **Reconcile uncertainty before resend.** A lost lease alone never proves that an external call
   failed or that an old worker cannot still send. Stop or otherwise establish quiescence of the old
   sender and reconcile with available provider evidence. Standard SMTP does not guarantee deduplication
   or a queryable submission result. If evidence cannot establish non-acceptance, leave the delivery
   unresolved for an authorized operator; any explicit risk-accepted resend needs its own delivery
   identity, recorded justification, and link to the earlier request. Never claim exactly-once mail.
6. **Keep message data controlled.** Store no provider credentials in intents, jobs, or artifacts.
   Enforce authorization and tenant scope for previews, attempts, attachments, sends, and recovery.
   Specify content retention, audit retention, access controls, backup, deletion and legal-hold behavior
   for the selected deployment before production activation; do not infer a retention duration.
7. **Stage activation.** Keep SMTP and customer email disconnected from production until the
   rendering and Communication activation gates pass. Manual send comes first. Automatic sending
   remains a later tenant option, off by default. This proposal does not authorize production
   migration, email, or renderer activation.

## Alternatives considered

- **Persist only completed attempts:** insufficient after restart or a crash around submission.
- **Send in the invoice transaction:** couples invoice posting to an external side effect and cannot
  make PostgreSQL and SMTP atomic.
- **Retry whenever a job lease expires:** a lease does not fence a provider call; this can send twice.
- **Persist queue messages as the only communication record:** job state is not the owner's durable,
  authorized record of what was reviewed and submitted.

## Consequences and open decisions

This adds owner-local persistence and operational state, but does not replace Messaging, Billing, or
the attempt log. Migration and retention design must account for existing attempt rows whose logical
communication is no longer in memory; do not fabricate missing recipients, content, or delivery
outcomes. Existing historical imports remain evidence only and must never become sendable.

The implementation must settle the precise transaction-aware job claim/fence operation, the safe
process-quiescence mechanism, SMTP timeout and configuration, and deployment-specific retention
before activation. The currently available job and Communication contracts must be checked for each
required atomic operation; a lease token or an in-memory lock is not a substitute.

## Validation required before activation

- PostgreSQL tests prove atomic intake, duplicate and conflicting keys, tenant isolation, authorized
  preview, rollback, competing dispatch, stale-generation rejection, and migration of existing rows.
- Fault-injection tests cover crash before submission, acceptance followed by lost response or failed
  persistence, worker lease expiry while a call is active, and restart recovery. Unknown outcomes do
  not cause a blind resend; SMTP acceptance is not presented as delivery to a person.
- End-to-end tests use the same stored Billing artifact for preview and send, and prove invoice
  posting remains independent of transport failure. Retention, backup, security, bounded workload,
  manual recovery, and the relevant renderer and Communication gates are reviewed separately.

## Implementation status

Compared with the code on 2026-12-25.

- [x] Stored intents, reviewed artifacts, fenced attempts, and recovery, in evaluation code and tests
- [ ] Use in production: retention, recovery, and the rendering gates are open (decisions 6 and 7)
