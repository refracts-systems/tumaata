# ADR-0150: Name the Billing Invoice Issued Event

- Status: Accepted
- Date: 2026-12-02
- Implementation: Implemented
- Implemented in: `98130da8` (2026-12-03)
- Amends: ADR-0110 (event type name)
- Compatible with: ADR-0082, ADR-0122, ADR-0148
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/billing/RULES.md`, `docs/architecture/communication.md`

## Context

ADR-0110 calls the event `invoice.issued`. Module manifests require released event identifiers to
start with the owning module's namespace, so that literal name cannot be released by Billing.

## Decision

The Billing-owned event is `billing.invoice.issued`, version 1. It records a newly posted customer
invoice and is appended to the existing transactional outbox in the same transaction as the invoice
and journal. Its payload contains the invoice, legal entity, and party identities. Replaying the
same invoice does not emit a second event. Historical invoices are not backfilled by guessing an
actor or occurrence time.

The event does not request or trigger an email. ADR-0110's manual-first policy and the rendering,
Communication, and deployment activation gates remain in force; automatic sending stays off by
default.

## Alternatives considered

- **Release `invoice.issued`:** conflicts with the module namespace contract.
- **Add a second alias event:** creates duplicate public facts and consumer ambiguity.
- **Publish after commit:** risks losing the event between invoice commit and publication.
