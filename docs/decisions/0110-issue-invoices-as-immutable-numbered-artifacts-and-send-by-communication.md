# ADR-0110: Issue Invoices as Immutable Numbered Artifacts and Send Them Through Communication

- Status: Accepted
- Date: 2026-10-25
- Implementation: Partial (rendering and sending invoices run only in evaluation)
- Implemented in: `a6e43318` (2026-11-20), `64298da1` (2026-12-04), `98130da8` (2026-12-03)
- Amends: None
- Compatible with: ADR-0082, ADR-0091, ADR-0102
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0150 (event type name),
  ADR-0287 (the renderer)

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Document rendering: [`../architecture/document-rendering.md`](../architecture/document-rendering.md)
> - Communication: [`../architecture/communication.md`](../architecture/communication.md)
> - Follow-ups: [`../proposals/erp-chains-next-steps.md`](../proposals/erp-chains-next-steps.md) (F2)

## Context

A billing document prints from the browser today (a print sheet, saved as a PDF by the user's
browser). That is not an artifact tumaata can stand behind: it is rendered on the user's machine from
live data, it has no stored copy, and it cannot be sent. Customers expect the invoice they were sent
to be the invoice on file, and an auditor expects the same bytes years later.

## Decision

1. **An issued document gets one immutable artifact.** Billing documents are already immutable once
   posted. Issuing captures a document snapshot (the existing `DocumentSnapshot`, with its checksum),
   renders it, and stores the artifact with the snapshot id, checksum, template version, renderer
   version, and the document's own number. A correction is a new document (a credit note), never a
   new rendering of the old one.
2. **Rendering is a job, behind the foundation port.** Billing enqueues a render job when it posts;
   a worker renders through `framework/foundation/document-rendering` with a native transactional
   renderer, so a slow render never holds the posting transaction. The artifact exists when the job
   completes; the document shows "preparing" until then.
3. **The renderer is `pdfnative`, added in its own change after the activation gates pass.** The
   owner accepted the native transactional profile the rendering architecture proposes as its
   default. It stays an evaluation dependency until the eight gates in
   [`document-rendering.md`](../architecture/document-rendering.md#12-activation-gates) pass
   (contract, ownership, security, determinism, conformance, workload, operational, dependency).
   Billing's ownership of invoices, which that document left open, is decided by ADR-0102. Until
   activation, the browser print sheet stays.
4. **Reading an artifact needs the document's read capability.** `GET` an artifact by document id
   returns the stored bytes with the checksum in a header; there is no regenerate-on-read.
5. **Email goes through Communication.** Posting an invoice records an `invoice.issued` fact through
   the outbox. A communication policy turns it into a `CommunicationIntent` for the customer's
   billing contact, attaches the artifact, and sends through the transport port with the idempotency
   key `artifact id + recipient`. Delivery attempts, retries, and failures are recorded by the
   Communication Platform; Billing never knows the provider.
6. **Sending is manual first, automatic as a tenant setting.** The first release has a "Send"
   action on an issued document. Automatic sending when a document is issued follows as a per-tenant
   setting, off by default.
7. **The transport is SMTP.** An SMTP adapter in `framework/modules/integrations` is configured per
   deployment (host, port, credentials outside the repository), so any provider that speaks SMTP
   works. A provider API adapter can be added later behind the same transport port.

## Consequences

- Invoices need a worker and a stored-artifact table before this works end to end; nothing here is
  active until the activation gates pass and a deployment configures SMTP.
- A tenant that edits its template changes future artifacts only; the version stored with each
  artifact says which template produced it.
- Resending sends the stored artifact, not a new rendering.

## Alternatives Considered

- **Render on every download:** rejected; the bytes change with the template and the data.
- **Render inside the posting transaction:** rejected; renderer time and failures would block money
  movements.
- **Let Billing call an email provider:** rejected by ADR-0082.

## Implementation status

Compared with the code on 2026-12-25.

- [x] Frozen facts, rendering, storage, review, and sending of an invoice, in evaluation code and tests
- [ ] The same in production: the gates of `document-rendering.md` and items 2 to 15 of the invoice list in the
  [roadmap](../roadmap/README.md) are open. Until then an invoice is printed from the browser and sent by hand
- [ ] Automatic sending as a tenant setting (decision 6)
