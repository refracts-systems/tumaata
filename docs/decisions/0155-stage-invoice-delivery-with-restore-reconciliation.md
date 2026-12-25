# ADR-0155: Stage Invoice Delivery with Restore Reconciliation

- Status: Accepted
- Date: 2026-12-04
- Implementation: Partial
- Implemented in: `d7cda8fb` (2026-12-04)
- Amends: ADR-0148 (staging evidence), ADR-0149 (attempt correlation)
- Compatible with: ADR-0110, ADR-0122, ADR-0153, ADR-0154
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/communication.md`, `docs/architecture/integration-architecture.md`, `docs/operations/invoice-communication-recovery.md`, `docs/roadmap/README.md`

## Decision

1. Run API, worker, and PostgreSQL with PITR on one small Linux VM or container deployment on
   the team's existing hosting provider. Isolate the renderer and SMTP worker. Use synthetic tenants,
   staging secrets, and a dedicated sending subdomain with SPF and DKIM. Record the actual host
   provider, runtime image, and subdomain in the activation evidence when selected.
2. Use Mailpit for routine staging. It captures submitted mail for inspection without forwarding.
   Run the final verification against one real SMTP relay with message logs and event webhooks,
   with recipients restricted to an internal allowlist. A self-hosted Stalwart instance is a
   candidate if it provides the required correlation evidence. The production relay is a separate
   decision.
3. Generate and persist the MIME `Message-ID` with the attempt before connecting to SMTP. Reuse
   the stored value for submission and investigation. Keep it separate from any provider-assigned
   ID. The selected relay must retain searchable evidence or a mapping if it rewrites the header.
4. Keep staging evidence for 90 days. Retain the activation evidence package with the release
   record permanently, using synthetic fixtures and excluding real invoice PDFs. Production invoice
   and attempt retention is pending confirmation with a tax adviser.
5. Exercise PITR with WAL archiving. The verification targets are RPO of at most five minutes and
   RTO of at most one hour. Start every restored environment with invoice sending disabled. A
   restored snapshot can lack an attempt already visible to the relay. Use a record outside the
   restored database to correlate the restored communication with its `Message-ID`. Retain that
   correlation in the relay evidence or the approved evidence store. Hold affected deliveries for
   reconciliation and continue holding cases without sufficient evidence. Verify that no such
   delivery is submitted again after restore. A database restore alone cannot recover these facts.

## Validation

Demonstrate operator access, relay lookup after a lost response, and restore to a point before
an attempt with a relay-visible `Message-ID`. Verify recovery timing, independent evidence and the
absence of a second submission. These staging decisions do not activate invoice email in production.

## Implementation status

Compared with the code on 2026-12-25.

- [x] A stored `Message-ID` for each attempt (decision 3)
- [ ] The staging deployment, a real relay, the evidence, and the restore exercise (decisions 1, 2, 4, and 5)
