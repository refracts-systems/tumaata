# ADR-0138: Persist the Communication Delivery Attempt Log

- Status: Accepted
- Date: 2026-11-29
- Implementation: Implemented
- Implemented in: `8ac8cf40` (2026-11-29)
- Amends: None
- Compatible with: ADR-0083, ADR-0091
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0148 (durability limited to the attempt log)
- Changes: `docs/architecture/communication.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Communication architecture: [`../architecture/communication.md`](../architecture/communication.md)

## Context

The Communication module is memory-only. Its delivery attempts are the evidence of what was sent to
whom through which provider, and they are lost when the process stops. The preview-and-log change left a
durable append-only table waiting for a schema owner.

## Decision

1. **The Communication module owns a `communication` schema** with one table,
   `delivery_attempts`: one row per attempt, with its number unique per communication and tenant.
2. **The table is append-only.** A database trigger refuses update and delete.
3. **The service reaches it through a port**, `CommunicationAttemptLog`, with a PostgreSQL and a memory
   implementation. Every send, retry, and recorded historical dispatch appends; listing reads the log.
4. **Only the attempt log becomes durable.** Intents, artifacts, prepared messages, and consumer state
   stay in memory; making them durable, an outbox, jobs, and provider adapters are separate decisions.

## Alternatives Considered

- **Persist the whole communication.** Rejected for now: it needs the outbox, retention, and rendering
  storage decisions that the architecture leaves open.
- **Store attempts as messaging events.** Rejected: messaging is not a queryable evidence store owned by
  Communication.

## Consequences

### Positive

- What was sent survives a restart and cannot be rewritten.

### Negative

- A send and its log are not one transaction: if the append fails after the provider accepted, the
  message is sent but the attempt is not recorded. The failure reaches the caller as a database failure.
- After a restart a communication's attempts can be listed, but not previewed or retried.

## Owner decisions (2026-11-29)

The owner chose that Communication owns a new `communication` schema.

## Validation

- An attempt written by the PostgreSQL log reads back, in order, for its tenant only.
- Updating or deleting an attempt fails, and a repeated attempt number fails.
