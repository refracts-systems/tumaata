# ADR-0141: Send Situation Escalations by E-mail

- Status: Accepted
- Implementation: Partial
- Implemented in: `accbedca` (2026-12-19), `4a168020` (2026-12-19), `da162fe7` (2026-12-24)
- Date: 2026-11-29
- Amends: ADR-0129 (escalation notifies in the application only)
- Compatible with: ADR-0083, ADR-0138
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0182 (decision 1: what starts an escalation e-mail), ADR-0204 (decision 4: names the first provider)
- Changes: `docs/architecture/communication.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Situations: [`./0129-adopt-situations-escalation-and-follow.md`](./0129-adopt-situations-escalation-and-follow.md)
> - Communication: [`../architecture/communication.md`](../architecture/communication.md)

## Context

An escalation reaches the flow owner and the supervisor only through the in-app inbox. Communication
renders and sends e-mail only with test transports, and no provider, outbox consumer, retry job, or
address source for a user exists.

## Decision

1. **Situations publishes an escalation event** through the outbox, in the same transaction as the
   escalation. It never calls a provider.
2. **Communication consumes it once** and sends one message per recipient and escalation level, with an
   idempotency key of situation, level, and recipient. Attempts are recorded in the log of ADR-0138.
3. **Retry is bounded.** A failed or unknown attempt retries with backoff up to five attempts within
   24 hours of the escalation, then stays for an operator; an unknown attempt is reconciled before a
   resend.
4. **The provider is a port.** A provider adapter and its credentials are a deployment concern and are
   chosen with the owner; no tenant-provided templates or scripts run.
5. **A user's address comes from identity**, and a user without one is skipped and shown as skipped.

## Alternatives Considered

- **Situations sends directly.** Rejected: provider calls would join a business transaction.
- **A daily digest instead of per escalation.** Smaller volume but later; the owner may prefer it.

## Owner decisions (2026-12-17)

The owner accepted:

1. The provider stays behind the port (decision 4). Which adapter runs, SMTP relay or another, is
   chosen per deployment; this record activates none.
2. One message per escalation, recipient, and level, not a daily digest.
3. At most five attempts within 24 hours, then an operator is asked.

## Implementation status

Partially implemented as of 2026-12-24. Current behavior is in
[`communication.md`](../architecture/communication.md) §6.4, not here.

- [x] Escalation event in the escalation's transaction; the consumer receives it through PgQue instead
      of a job since ADR-0182 (decision 1)
- [x] One message per situation, level, and recipient, with logged attempts (decision 2)
- [x] At most five attempts within 24 hours; an unknown attempt is never resent (decision 3)
- [x] Recording an operator's resolution of a failed or unknown attempt (decision 3)
- [ ] Reconciling an unknown attempt automatically; the provider port has no lookup yet, so an
      operator decides (decision 3)
- [x] Sending through the provider port (decision 4)
- [x] An SMTP adapter and a worker, which a deployment turns on (decision 4, ADR-0204)
- [x] Addresses from identity, with skipped recipients recorded (decision 5)
- [x] A route that shows skipped and failed messages; no screen yet (decision 5)

## Validation

- An escalation sends one message per recipient once, even if the sweep and the consumer run twice.
- A provider failure never fails the escalation, and the attempt is visible.
