# ADR-0151: Resume Invoice Preflight Jobs

- Status: Accepted
- Date: 2026-12-02
- Implementation: Implemented
- Implemented in: `98130da8` (2026-12-03)
- Amends: None
- Compatible with: ADR-0082, ADR-0110, ADR-0122, ADR-0148
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/communication.md`, `docs/architecture/durable-execution.md`

## Context

A typed failure before SMTP submission uses the existing bounded Process retry. Exhaustion leaves
the job in `manual_recovery`, which Process previously treated as terminal, while the Communication
delivery remains queued and has no attempt. The operator needs a way to continue after repairing the
preflight failure without reopening an uncertain or already submitted message.

## Decision

In the disposable-database evaluation only, an operator with Communication send, owner-read and
Process runtime-retry capabilities may resume that
specific job generation with a tenant-scoped idempotency key and reason. Process locks the job first;
Communication then locks its delivery and verifies the job identity, immutable document binding,
queued state and absence of an attempt. Communication records the request and Process records the
job-generation recovery in the same transaction as returning the job to pending. Replays return
the original receipt. Conflicting keys and later generations do not authorize another resume.

The Process state-transition guard permits this exception only for the invoice-send job with the
recorded preflight failure and Process-owned evidence for its current generation. Other terminal
jobs remain terminal. Attempt counts are retained; after another failed preflight the next operator
decision is required. This path cannot resolve an unknown SMTP outcome or authorize a resend after
submission. It does not activate production, relax rendering gates, or establish sender quiescence.

## Validation

Use PostgreSQL tests for rollback, concurrent idempotent requests, mismatched identity and generation,
tenant and authorization boundaries, immutable records, forbidden terminal transitions, and no SMTP
call before a successful resume. Test that unknown outcomes remain in reconciliation.
