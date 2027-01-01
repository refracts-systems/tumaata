# PgQue Messaging and Job Architecture

> **Status:** Canonical
>
> **Related documents**
>
> - Durable execution: [`./durable-execution.md`](./durable-execution.md)
> - Communication platform: [`./communication.md`](./communication.md)
> - Search architecture: [`./search-architecture.md`](./search-architecture.md)
> - State and consistency: [`./state-and-consistency.md`](./state-and-consistency.md)
> - Source-of-truth and derived-capability non-interference:
>   [`../decisions/0083-enforce-non-interference-between-source-of-truth-and-derived-capabilities.md`](../decisions/archive/0083-enforce-non-interference-between-source-of-truth-and-derived-capabilities.md)
> - Financial ledger: [`./financial-ledger.md`](./financial-ledger.md)
> - Process Studio event catalog: [`./process-studio.md`](./process-studio.md)
> - External integration surface: [`./integration-architecture.md`](./integration-architecture.md)
> - Async ADR: [`../decisions/0004-separate-events-jobs-and-workflows.md`](../decisions/0004-separate-events-jobs-and-workflows.md)
> - Messaging ownership ADR: [`../decisions/0038-move-internal-event-delivery-to-messaging.md`](../decisions/0038-move-internal-event-delivery-to-messaging.md)
> - PgQue as the default delivery: [`../decisions/0182-deliver-committed-events-through-pgque-by-default.md`](../decisions/0182-deliver-committed-events-through-pgque-by-default.md)
> - PostgreSQL architecture: [`./postgresql-19-architecture.md`](./postgresql-19-architecture.md)

## Position

The internal event path is the transaction-aware `MessagingService`, `messaging.event_outbox`,
PgQue, and completed consumer receipts. PgQue is the one delivery path for committed events, installed
in every environment and always on (ADR-0182). It does not claim that an external provider completed
delivery. Its consumers today are the escalation e-mail and the events to applications (ADR-0312); the others are handed their
event directly until they move. PgQue serves:

- domain-event fan-out;
- integration-event delivery;
- notifications;
- audit export;
- analytics ingestion;
- search indexing;
- cache invalidation hints;
- communication with extracted services.

The migrations install PgQue 0.2.2 because it was the latest stable release on 2026-12-23; 0.3.0 was
only a release candidate. 0.2.2 does not list PostgreSQL 19 as supported, although it passed the trial
and the tests here on 19.0, and 0.3.0 does. So 0.2.2 serves development, and the first production
release waits for a stable PgQue release that supports PostgreSQL 19. The upgrade is one new migration;
the trial upgraded 0.2.2 to 0.3.0-rc.2 and kept a waiting event.

Neither Messaging nor PgQue is the source of truth for business state, an active entity owner, or the
only background work primitive.

## Event Versus Job

```text
Event
-> a committed fact
-> transactionally appended through Messaging
-> may have many consumers
-> outbox as the record; PgQue fan-out

Job
-> work that one worker must perform
-> has priority, schedule, lease, and lifecycle
-> job table
```

## Atomic Publication

For a PostgreSQL-owned mutation, the owning domain constructs its event and invokes the public
transaction-aware Messaging contract inside the same PostgreSQL transaction as the domain mutation.
A failed append rolls back the mutation, and a failed transaction publishes no event.

For a TigerBeetle-backed financial operation, engine acceptance happens first. The subsequent
PostgreSQL transaction commits the outcome receipt, financial projection/provenance, and event or
outbox record together through the public Messaging contract. If that transaction fails, the
TigerBeetle transfer remains authoritative and the operation is unresolved until the same-ID
reconciliation path completes; PostgreSQL rollback does not undo the transfer. No event is emitted before TigerBeetle acceptance and a durable PostgreSQL receipt. A coordinator may publish only its
own Process-namespaced lifecycle facts; it must not impersonate another domain's event owner.

## Delivery Through PgQue

`EventDeliveryService` implements these rules (ADR-0182). Running it, watching it, and restoring it are
in [`../operations/event-delivery.md`](../operations/event-delivery.md).

- **The outbox is the record.** PgQue holds derived delivery state that can be rebuilt from
  `messaging.event_outbox`. It is never read as history.
- **One transaction.** `MessagingService.append` writes the outbox row, `published_at`, and the PgQue
  entry together. Domains never call PgQue. A repeated append sends nothing.
- **Identifiers only.** An entry carries the tenant id, event id, event type, and event version. The
  consumer reads the event from the outbox in the tenant's scope, because PgQue's reader role is not
  limited by queue or tenant.
- **Consumers are registered by the module that owns the effect**, under a stable consumer id. A batch
  is acknowledged only after each of its events is committed or handed to retry. Consumers do not
  depend on order between events. A new subscription also gets the outbox events of its types that it has
  no receipt for, back to the replay window the consumer declares.
- **A consumer runs without a principal.** It is part of the committed command's effect, so it may write
  only its own module's tables and jobs. Anything that leaves the system needs a worker's capability.
- **tumaata's worker runs the ticker, retries, and rotation**, one tick per second by default.
  `pg_cron` is not required.
- **A stopped consumer is an incident.** It blocks table rotation, so the queue grows for all consumers.
  Removing it gives up its position. That, and closing a dead letter, is recorded with who decided and
  why in `messaging.delivery_operator_actions`, whose rows never change.
- **The installer is a pinned, unmodified release file** applied by a reviewed migration. Provisioning
  creates the `pgque_*` roles first.
- **After a logical restore, PgQue is rebuilt before writes are accepted.** PgQue compares transaction
  ids, so state from another server can make it skip new events for good. The API and the event worker
  refuse to start while PgQue's state is ahead of the server's transaction id.

## Event Envelope

Every event includes:

```text
event_id
event_type
event_version
tenant_id
aggregate_type
aggregate_id
command_id
correlation_id
causation_id
idempotency_key
actor_principal_id
occurred_at
payload
```

Event names use past tense. Exact contract identity is `(event_type, event_version)`; the version is
not duplicated in the event name. Command, correlation, causation, and idempotency identities remain
distinct.

Cross-domain search, embedding, and analytics consumers may build tenant-scoped, rebuildable
projections from these committed events. They must preserve source and event versions, tolerate
replay, and never use projection delivery as the authorization or invariant boundary. Events are not
assumed to be a complete analytical rebuild source when retention or payload shape is insufficient.
Detailed rules are owned by [`search-architecture.md`](./search-architecture.md) and
analytics-architecture.md.

Process triggers and waits discover versioned event schemas through the Typed Event Catalog defined
by [`process-studio.md`](./process-studio.md). External CloudEvents are authenticated and normalized
by the connector boundary before entering internal event delivery. The outbox and the PgQue adapter
remain delivery mechanisms; the catalog and external envelope do not replace durable
event or consumer rules. See [`integration-architecture.md`](./integration-architecture.md).

## Consumer Rules

Consumers must:

- be idempotent;
- commit a PostgreSQL-local effect and completed consumer receipt in one transaction;
- treat a receipt as complete only after the effect commits;
- advance cursors only after durable completion;
- use bounded retries;
- route poison events to a dead-letter path;
- expose lag and failure metrics;
- preserve correlation metadata.

Consumer receipts retain the source event type, version, and idempotency identity alongside
consumer identity, completion state, and timestamps for at least the replay horizon. A duplicate
completion must validate that receipt snapshot against the current source event before suppressing
the local effect. Receipts do not provide exactly-once external delivery; external effects still
require provider idempotency and accepted/committed/unknown/reconciled operation state.

## Publication and External Delivery

Outbox insertion means durable delivery intent. `published_at` means durable acceptance by the
configured internal publication adapter, which is PgQue; it does not mean TigerBeetle acceptance,
every consumer, or an external provider completed an effect.

Use integration-owned operation state when delivery leaves PostgreSQL and has an independent
provider lifecycle. Do not perform unsafe dual-writes. Duplicate event delivery is independent from
duplicate financial submission: consumers deduplicate event identity, while the financial adapter
retries the same TigerBeetle operation identity.
