# ADR-0182: Deliver Committed Events Through PgQue by Default

- Status: Accepted
- Implementation: Partial
- Implemented in: `01613ca3` (2026-12-23), `ea5a907b` (2026-12-24)
- Date: 2026-12-23
- Amends: ADR-0033 (the PgQue activation gate), ADR-0038 (PgQue is inactive), ADR-0141 (decision 1:
  what starts an escalation e-mail)
- Compatible with: ADR-0003, ADR-0004, ADR-0091, ADR-0093, ADR-0124
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0189 (decision 11: the purchase order e-mail does not start from an event)
- Changes: `docs/architecture/pgque-messaging.md`, `docs/architecture/durable-execution.md`,
  `docs/operations/database-roles.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Current messaging rules: [`../architecture/pgque-messaging.md`](../architecture/pgque-messaging.md)
> - Current gate: [`./0033-extend-order-lifecycle-and-gate-pgque.md`](./0033-extend-order-lifecycle-and-gate-pgque.md)
> - Outbox and receipts: [`./0038-move-internal-event-delivery-to-messaging.md`](./0038-move-internal-event-delivery-to-messaging.md)
> - PgQue (external): <https://github.com/NikolayS/pgque>

## Context

Modules store events in `messaging.event_outbox` in the transaction of the change. Nothing reads that
table as a stream: no code sets `published_at`, and each consumer is handed one known event.

- Situations creates a job for the escalation e-mail, so the publisher knows its consumer.
- Communication has a handler for `procurement.purchase_order.confirmed`, but no production code calls
  it.

A new consumer therefore needs a change in every publishing module. PgQue was selected for this in
ADR-0004 and has been gated since ADR-0033. The owner wants it active by default.

**No measured load requires it.** The volume is small, and one polling worker could serve one
consumer. The reasons are architectural: publishers stop knowing consumers, there is one delivery path
in every environment, and few consumers have to move today. This is the owner's choice of direction.

### Trial of 2026-12-23

PgQue 0.2.2 (stable) and 0.3.0-rc.2 ran on a temporary PostgreSQL 19.0 server, outside the repository.
Both versions gave the same results unless noted.

| Checked                                                      | Result                                                                                                                                     |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Install                                                      | Passed, about 0.15 s; pure SQL and PL/pgSQL, no extension; 0.2.2 also installs as a non-superuser with `CREATEROLE` that owns the database |
| Rolled-back publish                                          | Not delivered                                                                                                                              |
| Transaction that commits after a later one was delivered     | Delivered in the next batch, not skipped                                                                                                   |
| Worker killed before commit, server stopped immediately      | Event delivered again, no partial effect                                                                                                   |
| Repeated failure                                             | Retried, then moved to the dead-letter table; other events continued                                                                       |
| Upgrade 0.2.2 to 0.3.0-rc.2 with a waiting event             | Event kept                                                                                                                                 |
| `pg_dump` restored into a server with a lower transaction id | **Failed**, see below                                                                                                                      |
| Consumer that stops (0.2.2)                                  | Table rotation stops: 27 MB and growing, against a constant 11 MB                                                                          |
| Eight first installs at once (0.2.2)                         | Three failed on creating the same role; all passed once the roles existed                                                                  |
| Reader role (0.2.2)                                          | Reads every event of every consumer; cannot send or tick                                                                                   |
| `receive` with a limit below the batch size                  | Refused with an error, nothing lost                                                                                                        |
| Insert, and insert with `send`, 4 clients (0.2.2)            | 31,651 and 7,928 transactions per second                                                                                                   |

**The restore failure.** PgQue decides what is new by comparing transaction ids. After a logical restore
into a new server, `ticker()` raised `Invalid PgQ state`, and one such queue stops the ticker for all
queues. An event sent before the server's transaction id passed the old value was never delivered, even
after the ticker worked again, although its row was stored. With the new server's transaction id above
the old one, the same steps lost nothing. Recreating one queue did not help. Dropping the `pgque` schema,
installing either version again, and sending the event again did. The PgQue documents searched do not
describe this.

The write-ahead log cost of an idle ticker was not established: background activity hid it.

## Decision

1. **PgQue is the delivery path for committed events, installed everywhere and always on.** There is no
   switch and no second path. It is limited to facts that may have several consumers.
2. **The outbox stays the record.** `messaging.event_outbox` holds the envelope and payload. PgQue is
   derived delivery state that can be dropped and rebuilt from the outbox. It is never read as history.
3. **`MessagingService.append` publishes in the same transaction.** A new outbox row, its
   `published_at`, and the PgQue entry commit or roll back together. A repeated append with the same
   idempotency key sends nothing. The public contract of `append` does not change, and domains never
   call PgQue.
4. **The queue carries identifiers only:** tenant id, event id, and the event type and version. A
   consumer reads the event from the outbox in the tenant's scope. PgQue's reader role is not limited
   by queue or tenant, so no business content may enter it.
5. **Consumers are registered by the module that owns the effect.** The registration names a stable
   consumer id and its event types. Every effect goes through `consumeOnce`, so a second delivery
   changes nothing. The batch is acknowledged only after each of its events is committed or handed to
   retry. Consumers must not depend on order between events.
6. **Jobs stay jobs.** Work for one worker, with a lease, schedule, or provider attempt, stays in
   `process.jobs`. A consumer may create a job as its effect.
7. **tumaata's worker runs the ticker, retries, and rotation.** `pg_cron` is not required. The default
   is one tick per second, because no consumer needs less. Several workers may run; only one ticks at a
   time.
8. **Failures are visible.** Ticker age, delay per consumer, dead letters, and queue size are reported.
   After bounded retries an event goes to the dead-letter table, and an operator replays or closes it.
   Removing a stopped consumer is an operator action and is recorded, because it gives up its position.
9. **The installer is pinned.** The unmodified SQL file of one release is stored in the repository with
   its version, checksum, and Apache-2.0 licence, and applied by a reviewed migration. An upgrade is a
   new migration. Nothing is downloaded at install time. Database provisioning creates the three
   `pgque_*` roles before migrations run.
10. **A logical restore rebuilds PgQue before writes are accepted.** The runbook stops the workers,
    reinstalls the schema, registers the consumers, and sends the outbox events that a consumer has no
    completed receipt for. Startup fails with a clear error when PgQue's state is ahead of the server's
    transaction id.
11. **It lands with its first consumer** (ADR-0091): the escalation e-mail. Situations then only
    publishes the event, and Communication subscribes and creates its send jobs. The purchase order
    e-mail follows when Communication stores those messages permanently.

### Gate for production

The first production release waits for a stable PgQue release that supports PostgreSQL 19. In the trial
0.2.2 worked, but it lists versions 14 to 18 and a development build of 19; 0.3.0 lists 19.0 and was
still a release candidate. This replaces ADR-0033's list, whose items are decisions 7 to 10 and the
tests under "Validation".

### Boundary with Alchemy Domain

PgQue delivers facts between modules. It does not store aggregate state or replace an aggregate's event
stream (ADR-0124). Until a phase review decides otherwise, an aggregate moved to Alchemy still publishes
its public events through `MessagingService`.

## Alternatives Considered

- **Keep PgQue gated until a load needs it.** This is the current rule and the cheapest today. Each new
  consumer keeps adding a dependency from its publishers, and moving later means moving more of them.
- **A worker that polls the outbox.** Smaller, with nothing to install, and enough for one consumer. But
  a position by time or id skips a transaction that commits late, so it needs its own visibility rule,
  position per consumer, retry, and cleanup. Those are the parts PgQue provides. This is the fallback if
  the production gate is not met.
- **Send the payload through PgQue and drop the outbox.** Rejected: the restore result shows that queue
  state can be lost, and the reader role is not limited to a tenant.
- **Use PgQue for jobs too.** Rejected: it has no lease per job or priority, and ADR-0004 keeps events
  and jobs apart.
- **An external broker.** Rejected: PostgreSQL stays the only stateful dependency (ADR-0091).
- **A setting to turn it on.** Rejected: two delivery paths would both need tests and support.

## Consequences

### Positive

- A new consumer needs no change in the publishing module.
- Every environment delivers events in the same way, and tests use the real path.

### Negative

- Every installation must run a worker, or events wait.
- Each appended event costs one more write.
- Each test database installs 91 more functions. The trial measured about 0.15 s and 241 locks per
  install; the repository calls `withTemporaryDatabase` 137 times. The effect on the suite, and on the
  local "out of shared memory" failures, must be measured before merging.

### Risks

- PgQue is young: its repository dates from April 2026 and calls the product early-stage. The outbox,
  the pinned file, and the private adapter limit what a replacement would touch.
- One stopped consumer grows the queue for all. Decision 8 makes it visible; it does not prevent it.
- One transaction that publishes many events makes one large batch, and a consumer must be able to
  receive all of it.
- Someone may restore a backup without the runbook. The startup check in decision 10 is the safeguard.

## Validation

- An append that rolls back delivers nothing, and an append repeated with its key delivers once.
- Two consumers each process an event once, also when a worker stops between the effect and the
  acknowledgement.
- An event that always fails reaches the dead-letter table while later events are processed.
- A consumer for one tenant's event cannot read another tenant's.
- Two workers running at once neither skip nor block ticks.
- A dump restored into a new server refuses to start, and after the runbook every event without a
  receipt is processed.
- The escalation e-mail tests of ADR-0141 pass with the subscription in place of the job.

## Implementation status

Partly built as of 2026-12-24, compared with the code on that date. Current behavior is in
[`pgque-messaging.md`](../architecture/pgque-messaging.md) and
[`event-delivery.md`](../operations/event-delivery.md).

- [x] PgQue 0.2.2 installed by a pinned migration (decisions 1 and 9)
- [ ] Database provisioning that creates the `pgque_*` roles; the first migration creates them
      (decision 9)
- [x] Outbox as the record; append publishes identifiers in the same transaction (decisions 2 to 4)
- [x] Registered consumers with receipts (decision 5)
- [x] Event worker with ticker, retries, and rotation (decision 7)
- [x] Figures in the worker's log, dead letters, and SQL to replay or close them (decision 8)
- [x] A stored record of who closed a dead letter or removed a consumer (decision 8)
- [x] Startup check, rebuild command, and restore runbook (decision 10)
- [x] Escalation e-mail as the first consumer (decision 11)
- [x] Purchase order e-mail, stored permanently but sent by a person and not from an event, as
      [ADR-0189](./0189-send-a-purchase-order-after-a-person-reviews-it.md) amends (decision 11)
- [ ] A stable PgQue release that supports PostgreSQL 19, before production

Measured on the same day on a temporary server: 31 PostgreSQL tests took 27.2 s with the installer and
26.6 s without, and the peak of locks while migrating rose by about a tenth (3,133 against 2,843 for one
database).
