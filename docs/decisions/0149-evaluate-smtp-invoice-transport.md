# ADR-0149: Evaluate the SMTP Invoice Transport

- Status: Accepted
- Date: 2026-12-02
- Implementation: Implemented
- Implemented in: `98130da8` (2026-12-03)
- Amends: None
- Compatible with: ADR-0082, ADR-0110, ADR-0122, ADR-0148
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0155 (attempt correlation)
- Changes: `docs/architecture/communication.md`, `docs/architecture/integration-architecture.md`

## Context

ADR-0110 selects SMTP for manually sending the stored invoice artifact. ADR-0148 requires a durable
attempt before submission and keeps SMTP disconnected from production until the renderer and
Communication activation gates pass. The transport needs a concrete implementation that can be
tested against an isolated SMTP server before those gates are assessed.

## Decision

Use the exactly pinned Nodemailer dependency in an evaluation-only adapter owned by Integrations.
The adapter accepts the existing `EmailTransport` contract and sends only the first invoice slice:
one recipient and one verified PDF attachment. It uses authenticated TLS, bounded operations, and
explicit envelope addresses. Credentials stay in the integration configuration and failures expose
no provider response or credentials. Provider errors, timeouts, and ambiguous outcomes are unknown;
they do not authorize automatic resend. A positive SMTP response means submission was accepted,
not that the recipient received or read the email.

The adapter is not composed into the production worker or API. It does not establish sender
quiescence after a process crash, provider reconciliation, retention, renderer safety, or deployment
readiness. Those requirements and the activation gates in ADR-0148 remain in force.

## Alternatives considered

- **Implement SMTP directly:** rejected; protocol parsing, TLS, authentication, and MIME handling
  require a maintained transport implementation.
- **Retry after a timeout:** rejected; the SMTP server may have accepted the message.
- **Activate with the evaluation adapter:** rejected; passing a local transport test does not satisfy
  the renderer, recovery, security, and operational gates.
