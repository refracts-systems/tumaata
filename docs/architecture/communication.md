# tumaata Communication Platform Architecture

> **Status:** Canonical target architecture; durable escalation, purchase order, and reminder e-mail that a deployment turns on, and evaluation-only invoice preview
>
> **Owns:** Communication intent, recipient/context/template boundaries, channel message contracts,
> immutable communication artifacts, delivery-attempt semantics, and timeline projection rules.
>
> **Does not own:** Business facts, domain lifecycle, workflow authority, document meaning, provider
> credentials, SMTP/SES APIs, or a universal notes/attachments/audit table.
>
> **Related documents**
>
> - Runtime architecture: [`./architecture-spec-v4.md`](./architecture-spec-v4.md)
> - Messaging and transactional outbox: [`./pgque-messaging.md`](./pgque-messaging.md)
> - Durable execution: [`./durable-execution.md`](./durable-execution.md)
> - Document artifacts: [`./document-rendering.md`](./document-rendering.md)
> - External integrations: [`./integration-architecture.md`](./integration-architecture.md)
> - Process Runtime: [`./process-studio.md`](./process-studio.md)
> - P3 audit and delivery boundary:
>   [`../decisions/0037-define-p3-audit-event-and-delivery-boundary.md`](../decisions/0037-define-p3-audit-event-and-delivery-boundary.md)
> - Messaging ownership:
>   [`../decisions/0038-move-internal-event-delivery-to-messaging.md`](../decisions/0038-move-internal-event-delivery-to-messaging.md)
> - Communication boundary decision:
>   [`../decisions/0082-adopt-communication-platform-boundaries.md`](../decisions/0082-adopt-communication-platform-boundaries.md)

## 1. Position

tumaata treats email as one channel of a Communication Platform, not as a direct business-side
effect and not as the business domain's provider wrapper.

```text
Business Domain
      ↓
Business Fact or explicit application/process request
      ↓
Transactional Outbox / command boundary
      ↓
Communication Policy
      ↓
Communication Intent
      ↓
Recipient + Policy + Context + Template
      ↓
Channel Message Model
      ↓
Rendered Communication Artifact
      ↓
Delivery Attempt
      ↓
Transport Adapter
      ↓
Provider
      ↓
Canonical Delivery Event
```

Business domains say **what happened** by emitting business facts. Application-level communication
policies may derive `CommunicationIntent` from those facts, while an explicit user or process request
may create an intent directly. Business domains do not depend on communication channels, templates,
recipients, transports, or providers. The Communication Platform resolves **who**, **which message**,
**which channel**, and **how delivery is tracked** without changing the business fact that caused it.

## 2. SAP-style internal separation, Odoo-style projection

Internally, tumaata follows a SAP-like capability split:

```text
Business Object
│
├── Domain Events
├── Audit Evidence
├── Status History
├── Notes / Conversation
├── Attachments
├── Workflow / Tasks
├── Document Artifacts
└── Communications
```

The backend must not become one `chatter_messages` table that mixes notes, audit, workflow,
attachments, document output, and provider delivery. Each concern keeps its owner, invariants,
retention, and correction rules.

The user-facing Activity Timeline may combine those facts:

```text
Purchase Order PO-2026-1042

13:02  Ricky created PO
13:10  Maya changed quantity 10 → 12
13:11  quotation.pdf attached
13:30  Approval requested
13:44  Manager approved
14:01  PDF generated
14:02  Email queued
14:03  Email delivered
14:15  Ricky added a note
```

The timeline is a rebuildable read projection. It is not the communication execution model, an
audit authority, or a replacement for Workflow, Document, Messaging, or domain-owned history.

## 3. Ownership boundaries

| Concern                                                | Owner                                                                                             |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Business state, lifecycle, authorization, corrections  | Owning domain such as Sales, Procurement, Accounting, or Inventory                                |
| Domain facts and transactional publication             | Owning domain plus `framework/modules/messaging`                                                  |
| Communication-intent derivation and delivery lifecycle | Application communication policy plus the Communication capability, behind public contracts       |
| Recipient resolution and actual recipient snapshot     | Communication capability and tenant-scoped resolver                                               |
| Template selection and context version                 | Communication capability; template ownership remains a separately approved configuration boundary |
| HTML/plain-text message rendering                      | Channel renderer behind the communication port                                                    |
| Document meaning and immutable PDF artifact            | Owner-local Document Platform contract and owning domain                                          |
| Workflow approvals and assignments                     | Process Runtime / owning workflow capability                                                      |
| Provider protocols, credentials, webhooks              | `framework/modules/integrations` or approved provider adapters                                    |
| Activity Timeline                                      | Rebuildable query projection; never authoritative                                                 |

`framework/foundation/communication` contains renderer- and provider-neutral contracts and Effect ports.
`erp/modules/communication` stores escalation e-mails (§6.4), purchase order e-mails (§6.5), and, for
evaluation only, a frozen invoice preview. Payment reminders are in §6.7. Communication owns those messages and the append-only delivery
attempt log ([ADR-0138](../decisions/0138-persist-the-communication-delivery-attempt-log.md)); it
does not own another domain's aggregate, provider credentials, or a generic mutable communication table.

## 4. Communication Intent

The primary semantic primitive is `CommunicationIntent`, not `Email`.

```text
purchase-order-approved
invoice-issued
invoice-overdue
workflow-approval-requested
account-invited
security-notification
```

An intent contains tenant scope, an owner-local subject reference, source-event identity when derived
from a committed event, semantic audience, requested channels, priority, locale/timezone hints,
correlation, and an idempotency key. An explicit request has no source event; its command records
the authenticated requester separately.
It does not contain SMTP, SES, HTML, provider IDs, or arbitrary recipient addresses.

An application communication policy may derive an intent from `InvoiceIssued`:

```text
InvoiceIssued
  ↓
communication policy
  ↓
invoice-issued intent
  ↓
BillingContact(invoice.customer)
  ↓
email policy
  ↓
versioned template + context
```

An explicit request follows a separate application path:

```text
User or process clicks "Send invoice again"
  ↓
RequestCommunication
  ↓
CommunicationIntent
```

One domain event may produce multiple intents. Domain event names remain independent of channel names:
`InvoiceIssued`, not `InvoiceIssuedEmail` or `InvoiceIssuedSMS`.

## 5. Transactional outbox

Automatic communication follows the existing Messaging boundary in two idempotent transactions:

```text
BEGIN
  issue invoice
  append InvoiceIssued through Messaging
COMMIT

outbox consumer
BEGIN
  derive CommunicationIntent through communication policy
  persist intent idempotently
COMMIT
```

The first transaction proves that business truth and its committed fact are atomic. The second
transaction proves durable policy derivation without making the business domain depend on channels,
templates, recipients, or providers. An explicit `RequestCommunication` command may create an intent
directly through its own authorized, idempotent command transaction. The worker, renderer, or provider
must never be called synchronously from the business transaction.

Situation escalations follow this path durably (§6.4). A purchase order is sent by a person instead
(§6.5). New durable communication must use the
existing Messaging/PgQue/job semantics, not a fourth workload class or an unbounded promise fan-out.

## 6. Logical communication and delivery attempts

A logical `Communication` is separate from each provider call:

```text
Communication #123
│
├── Attempt #1 → temporary provider failure
├── Attempt #2 → accepted
└── Provider event → delivered
```

The logical record binds:

```text
communication_id
tenant_id
intent_type
subject
audience
channels
status
recipient_snapshot
template reference
context reference
communication artifact reference
```

An attempt binds attempt number, provider, provider message ID, status, failure classification, and
timestamps. Retrying creates another attempt for the same logical communication; it does not create a
new business notification or re-render by default.

`ACCEPTED`, `DELIVERED`, `BOUNCED`, `REJECTED`, and `COMPLAINED` are distinct external states.
`UNKNOWN` belongs to a `DeliveryAttempt`, not to the final state of the logical `Communication`.
Provider acceptance never proves recipient delivery. An unknown attempt moves the logical
communication into `reconciling` (or keeps it operationally pending) until a canonical provider
event or explicit manual recovery resolves the uncertainty.

### 6.1 Historical dispatch evidence

A cutover can bring evidence that a document was emailed before tumaata held the customer
([ADR-0120](../decisions/0120-retain-imported-documents-and-record-historical-dispatch-outcomes.md)).
`recordHistoricalDispatch` stores that evidence as one communication with one attempt. It records an
outcome; it never renders, resolves recipients, or calls a transport, so an import cannot email a
customer.

| Source evidence                       | Attempt status | Communication status |
| ------------------------------------- | -------------- | -------------------- |
| Sent, with provider evidence          | `accepted`     | `accepted`           |
| Failed                                | `failed`       | `failed`             |
| Unknown, or the evidence is ambiguous | `unknown`      | `reconciling`        |

A historical dispatch is not claimed as `delivered` unless a later canonical provider event says so.
It carries a reference to the retained source bytes (`documentArtifactId`, SHA-256, filename, media
type), which the document's owner stores. Its identity is `tenant_id + source_system +
source_reference`: a replay returns the stored record, and a replay with different evidence fails.
Nothing can send a historical communication, because it has no rendered artifact and its
original recipients and content are not ours to resubmit. An `unknown` record stays `reconciling`
until a person resolves it; resolution is not yet a command. The historical communication and its
deduplication state are memory-only; the attempt can use the PostgreSQL log adapter.

### 6.2 Preview before send, and the attempt log

Sending to someone outside the tenant cannot be undone, so reviewing and sending are separate
operations with separate capabilities, both denied by default and scoped to the caller's tenant (another
tenant's communication is `CommunicationNotFound`):

| Operation | Capability                         | Effect                                                                                                                                                                   |
| --------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Preview   | `communication.communication.read` | The recipient, subject, HTML, and text as they would be sent. Calls no transport; repeatable.                                                                            |
| Send      | `communication.communication.send` | Has to name what was reviewed: the artifact of an invoice (§6.3) or the content hash of a purchase order (§6.5). Another rendering is refused before anything is queued. |

The attempt log has no update or delete operation: an attempt is only ever appended, and a reader
gets frozen copies. PostgreSQL keeps it (ADR-0138). A transport call and its attempt are not atomic, so
the attempt is committed on its message before the call (§6.3 to §6.5), and a call whose outcome was not
recorded becomes unknown.

### 6.3 Durable invoice communication boundary

[ADR-0148](../decisions/0148-stage-durable-invoice-communication.md) extends ADR-0138's attempt-only
scope. Communication owns durable tenant-scoped intent, recipient snapshot, prepared content,
artifact reference, and dispatch state. Billing remains the authority for the invoice and its stored
artifact. The evaluation-only preparation service stores a frozen preview using an authorized Billing
artifact and a selected Party contact. It requires Communication read and send capabilities, Billing
document-read, and Party read; a replay with a different invoice or contact is rejected. Its preview
rechecks owner access and artifact identity. Preparation never queues or sends mail. A separate
authorized send of that preview atomically creates a delivery record and a Process job; the same
artifact and recipient cannot receive another initial delivery. An isolated evaluation worker checks
the stored PDF's identity and checksum before submission. It commits the in-flight attempt and its
MIME `Message-ID` under the Process fence before connecting to SMTP. It records a matching receipt and
completes the job atomically, or records an unknown
outcome when a reclaimed lease finds an earlier attempt in flight. Provider failures are treated as
unknown, not blindly retried. The worker uses an injected transport and is not composed into the
production runtime; no production SMTP adapter or route is active. The evaluation worker requires
Communication read and send, Billing document-read, and Party read before claiming a job. Recovery checks the fenced
delivery before loading the preview or PDF, so a missing or corrupt artifact cannot hide an
abandoned in-flight attempt. A still-queued delivery remains queued during this check. Delivery
status reads recheck Communication, Billing and Party access but do not require readable PDF bytes;
preview and enqueue still require an intact stored artifact. The same authorized invoice path reads
attempt evidence after restart without requiring the PDF. The legacy Communication service excludes
invoice records from its durable-log fallback, so its broader historical lookup cannot bypass invoice
owner authorization.

The worker renews the lease after preflight and before recording the in-flight attempt, then
renews it every minute while the SMTP call is active. A renewal failure interrupts the call and
leaves the in-flight attempt for fenced recovery; interruption does not prove that SMTP did not
accept it or that a sender on a failed host is quiescent. A PostgreSQL and local SMTP test expires
the lease while a call is stalled, advances the heartbeat clock, observes local disconnection, and
verifies that a replacement records `unknown` without another SMTP submission.

The invoice evaluation has a concrete `EmailRenderer` for the single versioned invoice template.
It verifies the intent, tenant, context, message shape and PDF attachment, escapes text in HTML,
and records hashes of the rendered HTML and text. It rejects unsupported nodes and template
versions; it is not a general template engine and is not composed into production. The evaluation
HTTP-to-SMTP test compares the reviewed content with the submitted MIME body.

The evaluation service also lists a bounded page of `reconciling` invoice deliveries for authorized
operators, rechecking Billing and Party access for each result. Pages use delivery IDs as cursors;
the queue changes concurrently, so operators must start a new scan to discover older deliveries that
enter reconciliation later. Listing does not resolve an outcome or authorize a resend.

An authorized operator may record an append-only observation against the unresolved attempt using
an idempotency key. The record contains an observer identity, a reported observation kind, and an
optional opaque reference. References and reports are operator assertions: this evaluation service
does not verify provider evidence or sender quiescence. Recording or reading an observation never
changes delivery status, proves non-acceptance, or permits resubmission. Retention and the verified
evidence and quiescence mechanisms remain activation decisions. PostgreSQL binds each report to an
existing unknown attempt of the same tenant and delivery, and rejects changes or deletion. The
reconciliation queue and observation pages have tenant-scoped pagination indexes.
The evaluation operator sequence is in the [recovery rehearsal](../operations/invoice-communication-recovery.md).

Before creating a delivery job, the evaluation invoice send limits sender, reply-to, and recipient
addresses to ASCII dot-atom mailboxes with a maximum of 254 characters, 64 in the local part, and
63 in each domain label. The SMTP evaluation adapter enforces the same profile and
checks the submitted envelope against the preview. Quoted and internationalized mailboxes are
unsupported in this slice.

After the worker confirms a delivery is still queued, a typed preflight failure before submission
uses Process's delayed, bounded job retry. Exhaustion places the job in Process manual recovery;
the Communication delivery remains queued and has no SMTP attempt. The Process operator inbox can
show the job. The evaluation delivery read also returns the Process job status after checking the
job's identity and the caller's owner-read permissions; it does not expose the job payload or lease
capability. The delivery and job status are separate reads and can change during the request; they
are operational indicators, not authorization to resend. An evaluation command requiring
Communication send, owner-read and Process runtime-retry capabilities may
resume a specific exhausted preflight generation with a durable idempotency key and reason; it
locks Process before Communication and requires the delivery still be queued without an attempt.
The request and job recovery record commit with the job transition. This action never resumes an
unknown SMTP outcome. Process requires a Communication-owned evidence service to check the stored
receipt and locked delivery before the transition; an untrusted replacement cannot be used as
evidence. See [ADR-0151](../decisions/0151-resume-invoice-preflight-jobs.md).
Database failures are left to lease expiry because the database outcome may be uncertain. Once
submission starts, this preflight retry path is never used: unknown outcomes require reconciliation.

An isolated PostgreSQL and local TLS SMTP test stages a Billing invoice, renders and stores its PDF
through the evaluation worker, and sends those stored bytes through the Communication evaluation
worker. It verifies accepted and lost SMTP responses, durable status and attempts, and that a lost
response does not create another send. It also expires a lease while an SMTP call is still active:
the replacement records an unknown outcome without submitting again, and the old worker cannot
commit even when the server later acknowledges the submission. When the server reads the message
but stalls its response, the timeout closes the local connection and persists an unknown outcome;
the next worker does not resubmit. A separate local test also observes connection closure after
fiber interruption. Another test commits an in-flight attempt, runs the real SMTP adapter in a child,
and kills that child after local SMTP acceptance but before persisting a receipt. After lease expiry,
the evaluation worker records an unknown attempt and does not submit again. The parent test process
owns the job and database operations. A further test runs the complete evaluation worker in a child
using PostgreSQL-backed Process, Billing, Party contact and Communication services, kills it after SMTP
acceptance and before its finish transaction, then starts a fresh worker process to reconcile without
another submission. The selected contact and the worker's membership and grants are stored in
PostgreSQL; a suspended member cannot run recovery until reactivated. The transport is instrumented
to pause after acceptance, and the worker principal is supplied directly by the test rather than
authenticated through a production session. Neither test exercises a production deployment or host
failure.
These observations do not prove provider non-acceptance or sender quiescence after a host failure.
The tests use synthetic invoice facts; other scenarios in the same suite use a substitute contact
book and email renderer. They do not prove deployment isolation or the activation gates.

The Order-to-Cash PostgreSQL test also posts and replays an invoice while an independent SMTP
submission is stalled, then verifies that the submission's lost response is unknown. Posting remains
disconnected from the evaluation transport. New customer invoices emit the Billing-owned
`billing.invoice.issued` fact in their posting transaction; [ADR-0150](../decisions/0150-name-the-billing-invoice-issued-event.md)
resolves the event name used in ADR-0110. No automatic email consumer is enabled.

Unregistered evaluation HTTP groups provide preview, manual enqueue, delivery and attempt reads,
recovery queue and observation reporting, and a Billing-owned PDF read. They forward bearer principal
and tenant scope to the owner services, return `no-store` responses, and verify the PDF checksum.
Observations remain unverified reports and never authorize a resend. These groups are not in the
production API or the module manifests. An evaluation test exercises bearer middleware, the HTTP
groups, a PostgreSQL-backed local session and authorization, the Party contact, owner services, the
stored PDF and a local SMTP server in one flow. It rejects a stale preview, a suspended membership,
a foreign tenant and a revoked session. The worker's principal remains a test substitute. This
does not establish deployment readiness or activate the routes.

Intake and any job enqueue commit atomically through the existing owner and job contracts. A committed
dispatch identity precedes the external call, and outcome plus append-only attempt evidence commit
together under a current fence. An expired lease cannot establish whether SMTP accepted a message or
whether an old sender can still transmit. Reconcile and establish quiescence before retry; unresolved
outcomes require authorized recovery, with a separately identified and justified risk-accepted resend.
Deployment retention and operational recovery must be decided before production activation.

### 6.4 Situation escalation e-mail

[ADR-0141](../decisions/0141-send-situation-escalations-by-email.md) sends each escalation of a
situation to the people it escalates to. Followers are told in the application only.

1. Situations appends `situations.situation.escalated` in the escalation's transaction, and PgQue
   delivers it to Communication's consumer (ADR-0182). Nothing about recipients or providers is read there, so neither can
   fail an escalation.
2. The consumer records its receipt and one row per recipient in `communication.escalation_messages`
   in one transaction. Recipients are the holders, at that moment, of the capability Situations names
   for the level (`escalationCapability`) in the situation's legal entity, which the event carries; for an
   event without one, only tenant-wide holders. A row is unique per tenant, situation, level, and
   recipient, and freezes the content and the address Identity holds. A recipient with no account, a
   disabled account, or an address outside the SMTP mailbox profile is stored as `skipped` with the
   reason.
3. Every attempt is its own `communication.escalation.send` job. The attempt is committed under the
   Process fence before the provider is called, and its outcome, its log entry, and the next job are
   committed together afterwards.

| Outcome of an attempt                       | Message status | Next                                                   |
| ------------------------------------------- | -------------- | ------------------------------------------------------ |
| Accepted                                    | `accepted`     | Nothing                                                |
| Temporary failure or rate limit             | `queued`       | Retry after about 5 minutes, 30 minutes, 2 and 8 hours |
| The same, with no attempt or time left      | `failed`       | An operator; five attempts, within 24 hours            |
| Permanent refusal                           | `failed`       | An operator; never retried                             |
| Unknown, or the worker was lost mid-attempt | `reconciling`  | An operator; never resent, because it may have arrived |

The 24 hours run from the escalation, so a worker that was away longer sends nothing stale and
records `deadline-passed`. The worker needs `communication.communication.send`.

`GET /communication/escalation-emails` shows the messages with their reasons, attempts, and
resolutions, never the address or the content, to holders of both
`communication.communication.read` and `situations.situation.read`. `waiting=true` keeps those an
operator still has to decide on.

An operator decides once on each `failed` or `reconciling` message through
`POST /communication/escalation-emails/:id/resolution`, with `communication.communication.send` and
`situations.situation.read`:

| Resolution  | Meaning                                                     | Allowed for             |
| ----------- | ----------------------------------------------------------- | ----------------------- |
| `delivered` | It did arrive, for example according to the provider's log  | `reconciling`           |
| `informed`  | The recipient was told another way                          | `failed`, `reconciling` |
| `closed`    | Nothing more is needed, for example because someone took it | `failed`, `reconciling` |

The decision is kept with the person and the time in `communication.escalation_resolutions` and never
changes; repeating it returns it, and a different one is refused. It sends nothing, and the message
keeps its status and attempts.

Limits today: while a deployment does not send (§6.8), each escalation leaves one pending send job per
recipient. A worker started later turns escalations older than a day into `deadline-passed` messages and sends
only the recent ones. Also, the provider port cannot look up an earlier submission, so an unknown outcome is not reconciled
automatically; no screen shows the messages, only the routes above; and the text is Indonesian only,
because no user language is stored yet (ADR-0144).

### 6.5 Purchase order e-mail

[ADR-0189](../decisions/0189-send-a-purchase-order-after-a-person-reviews-it.md) lets a person send a
confirmed purchase order to a contact of its supplier. Confirming an order sends nothing.

1. `preview` makes the e-mail from the snapshot the order kept at confirmation (ADR-0188), in the
   supplier's language or Indonesian, with dates in the tenant's time zone. It stores nothing and
   returns a hash of the recipient and the content.
2. `send` names that hash. The e-mail is made again; when the hash differs, it is refused with
   `PurchaseOrderEmailChanged`. Otherwise it is stored in `communication.purchase_order_messages` with
   its first job, in one transaction. The client chooses the id, so a repeated request sends once.
3. A worker delivers it as in §6.4: the same outcomes, retries, and limit of 24 hours, which run from
   the request. Before each attempt it reads the order again, and an order that is no longer confirmed
   ends the message as `failed` with `order-not-confirmed`. An order cancelled during the provider call
   can still arrive.
4. An order has one e-mail in progress per address. When an earlier one is `reconciling`, a new send has
   to name it and give a reason, and both are stored. That is the only way out of `reconciling`; there is
   no operator decision as for escalations.

| Operation     | Capabilities                                                                                                      |
| ------------- | ----------------------------------------------------------------------------------------------------------------- |
| `preview`     | `communication.communication.read`, and to read the order, its supplier relationship, and the supplier's contacts |
| `send`        | The same, with `communication.communication.send` instead of `read`                                               |
| `list`        | `communication.communication.read`, `procurement.purchase_order.read`, `party.read`                               |
| Worker's pass | `communication.communication.send`, `procurement.purchase_order.read`                                             |

The order decides the legal entity, so a person whose role is limited to another one is refused.

Routes: `GET /communication/purchase-orders/:id/email-preview`, and `GET` and `POST
/communication/purchase-orders/:id/emails`. The `POST` sends, while the deployment does (§6.8). The sender address is a setting of the worker and is
not part of the preview.

### 6.6 What a user wants by e-mail

[ADR-0201](../decisions/0201-version-targets-and-recheck-before-sending.md) lets each user turn off one kind of
e-mail that tumaata writes to its own users. Today the only kind is `situation_escalation`. The notice inside
the application stays. A message to a customer or supplier is not a kind: whoever sends it decides.

A tenant can require a kind from a severity on, with `communication.email_requirement.configure`. The
requirement wins over the preference, and a user's own setting shows it as `requiredFrom`, so nobody is told
that an e-mail is off while it still comes. Both are read when a message is queued. A recipient who turned it
off is stored as `skipped` with the reason `turned-off`, like one without an address.

Routes: `GET` and `PUT /communication/my-email-preferences` for any active member, about themselves only, and
`PUT /communication/email-requirements`.

### 6.7 Payment reminders

[ADR-0201](../decisions/0201-version-targets-and-recheck-before-sending.md) reminds customers of overdue
invoices in runs that a person reviews.

1. `propose` lists each customer of a legal entity with something overdue: the invoices, the level, the
   amount, the contacts that can be reached, and why a customer or an invoice is left out. It stores nothing.
2. `startRun` takes what the person kept: per customer the contact, its address, and the invoices. The client
   chooses the run id, so a repeated request starts one run. What changed since the review stops only the
   message it belongs to, never the run.
3. Right before every attempt the worker asks the same rules again and writes the message again. An invoice
   that was paid, credited, or held leaves the message and says so. A message with nothing left ends as
   `skipped`. Outcomes, retries, and the limit of 24 hours are those of §6.4, and `reconciling` is never
   sent again by itself.
4. `withdrawRun` takes back what no worker has started to send.

| Left out                                        | Reason              |
| ----------------------------------------------- | ------------------- |
| Everything is paid, held, or too early          | `nothing-left`      |
| Unapplied credit is at least what is asked      | `covered-by-credit` |
| Another reminder to the customer is on its way  | `in-progress`       |
| The last one is younger than the interval       | `recently-reminded` |
| No contact with a usable address                | `no-address`        |
| The contact has another address than reviewed   | `address-changed`   |
| Somebody withdrew the run                       | `withdrawn`         |

A legal entity sets from how many days overdue each of at most three levels applies, and the days between two
reminders to one customer. Without a setting the levels start after 1, 15, and 30 days, 7 days apart. An
invoice rises one level per message that was sent or may have been.

A hold keeps an invoice or a whole customer out: `disputed`, `promised` with the day of the promise, or
`postponed`. It ends on its day or when somebody releases it. It changes nothing in Billing or Settlement.

A promise whose day has passed while its invoices are still open is broken
([ADR-0212](../decisions/0212-tell-who-took-a-promise-that-it-was-not-kept.md)). `PaymentPromiseService.listBroken`
lists these with `communication.reminder.read` and `settlement.report.read`, at `/communication/broken-promises`, and
Situations tells who took the promise. A new hold on the same invoice or customer replaces it.

| Operation                                  | Capability in the legal entity              |
| ------------------------------------------ | ------------------------------------------- |
| `propose`, and reading runs, holds, policy | `communication.reminder.read`               |
| `startRun`, `withdrawRun`                  | `communication.reminder_run.start`          |
| `hold`, `releaseHold`                      | `communication.reminder_hold.set`           |
| `setPolicy`                                | `communication.reminder_policy.configure`   |

A proposal and a run also need `party.read`, because they show addresses. A proposal and the worker read the
debt itself, so they need `settlement.report.read` and `billing.document.read`; the worker also needs
`communication.communication.send` and `accounting.legal_entity.read`.

Routes under `/communication`: `reminders/proposal`, `reminder-runs` with `/:id/withdraw`, `reminder-policy`,
and `reminder-holds`. A run is started only while the deployment sends (§6.8), and can always be withdrawn.

### 6.8 Sending

[ADR-0204](../decisions/0204-send-stored-email-through-the-relay-of-a-deployment.md) sends the e-mails of
§6.4, §6.5, and §6.7 through the SMTP relay of the deployment.
[`email-delivery.md`](../operations/email-delivery.md) says how to run it.

`TUMAATA_EMAIL_SENDING` is off by default. While it is off, the API answers `service_unavailable` to a request
to send an order or to start a reminder run, and stores nothing.

The connection is encrypted and signed in; no setting changes that. Each message has its own connection.

| What happened                                                              | Outcome     |
| -------------------------------------------------------------------------- | ----------- |
| No connection, a wrong certificate, a refused sign-in or sender            | `temporary` |
| The relay refuses the recipient or the message for now (4xx)               | `temporary` |
| The relay refuses the recipient or the message for good (5xx)              | `permanent` |
| The body was being sent, and the connection or the answer was lost         | `unknown`   |

The log names the step and the code of a refusal, never the relay's words, because they can name the recipient.

## 7. Idempotency and retry

The logical idempotency identity is derived from stable business semantics:

```text
tenant_id + intent_type + intent_idempotency_key
```

A retry of the same event and logical intent must not create another communication. Provider calls
have their own provider idempotency identity and attempt state. These identities remain separate
from lease/fencing generations.

Retry policy is delivery-owned:

```text
temporary failure / timeout / rate limit → bounded retry with backoff and jitter
invalid address / hard bounce / policy rejection → no automatic retry
unknown outcome → reconcile before resubmission
```

The platform must not claim exactly-once external delivery. It provides durable idempotent intent and
attempt handling.

## 8. Recipient resolution and snapshots

Business domains use semantic audiences:

```text
BillingContact(customer)
SupplierOrderContact(supplier)
WorkflowAssignee(workflow)
AccountOwner(account)
TenantAdministrator(tenant)
```

A resolver produces an immutable `RecipientSnapshot` containing both the logical audience and the
actual mailbox addresses used. Audit can therefore answer both:

```text
Who was intended?
Which addresses were actually used?
```

Recipient resolution is tenant-scoped and versioned. A later contact change does not rewrite the
recipient snapshot of a historical communication.

## 9. Context and template versioning

Templates receive a validated, minimized `CommunicationContext`:

```text
invoice-issued-context-v1

company.name
customer.name
invoice.number
invoice.issueDate
invoice.dueDate
invoice.total
invoice.currency
document.downloadUrl
support.email
```

The context contains no database client, ORM object, repository, secret, filesystem capability,
network capability, or arbitrary JavaScript. Context contracts are versioned independently from
internal domain tables and services.

Template selection stores:

```text
template_id
template_version
context_type
context_version
locale
```

Resolution may fall back from tenant template to approved industry/default template, but the selected
version is always recorded. Template history is immutable; editing creates a new version.

## 10. Message Model and email AST

HTML is an output format, not the canonical representation. Email authoring uses a bounded,
channel-specific message model:

```text
Email Message
├── preheader
├── heading
├── text
├── image
├── key/value section
├── table
├── CTA button
├── divider
└── spacer
```

The contract is `EmailMessageNode` → HTML renderer plus plain-text renderer. The email design system
uses email-specific primitives and does not reuse interactive web primitives such as dialogs, tabs,
popovers, drag handles, or tooltips.

Shared communication primitives are limited to intent, context, recipient snapshot, artifact, and
delivery-attempt contracts. Each channel owns its message model:

```text
CommunicationIntent
       ↓
Channel compiler
   ├── EmailMessageNode
   ├── SmsMessage
   ├── PushMessage
   └── WhatsAppMessage
```

tumaata deliberately does not define a universal `MessageAST`; email layout capabilities must not
become a lowest-common-denominator contract for channels with different semantics.

A raw HTML template may exist only as a compatibility escape hatch. It must be isolated, explicitly
classified, sanitized/validated, and never become the default authoring model. Arbitrary tenant
JavaScript, remote code, filesystem access, internal network access, and process execution remain
forbidden.

## 11. Email artifact and existing document artifacts

Rendering produces an immutable `CommunicationArtifact` containing the selected template/context
versions, subject, HTML/plain-text outputs, content hashes, renderer version, and attachment
references.

Attachments reference an existing immutable Document Platform artifact:

```text
InvoiceIssued
      ├── Document Platform → invoice.pdf artifact
      └── Communication Platform → attach documentArtifactId
```

The email subsystem must not re-render an invoice PDF. The same document artifact may be used for
download, email, print, archive, and audit. Attachment policy may choose an attachment, secure
expiring link, authenticated link, or deep link based on size and sensitivity.

## 12. Renderer and transport boundaries

The email renderer converts a validated message model into HTML and plain text. It does not send
mail. Mailbox names, addresses, subject, and header values reject control characters; header names
are restricted to printable field-name characters. `EmailTransport` accepts a prepared email, a
preallocated attempt identity, and bytes for each referenced attachment. It returns a typed delivery
receipt or stable transport failure.

Provider adapters may implement SMTP, SES, Postmark, Resend, or an enterprise gateway. Provider
credentials, quotas, provider message IDs, response payloads, webhook signatures, and retry details
remain below the transport/integration boundary.

Provider webhooks follow this evidence path:

```text
Provider Webhook
      ↓
Opaque raw provider evidence
      ↓ verify signature and retain access-controlled evidence
Canonical Delivery Event
      ↓
Communication / DeliveryAttempt update
```

Raw evidence may be retained by the integration owner with opaque storage, access control, bounded
retention, and a content hash. Upstream communication contracts receive only the canonical delivery
event and an optional evidence reference; raw provider semantics do not leak into domain contracts.

Tenant sender identity and transport policy are resolved separately from templates. Domain
verification, SPF, DKIM, DMARC, reply-to policy, and provider credentials are infrastructure or
integration concerns, not template inputs.

## 13. Activity Timeline projection

The Activity Timeline is a **federated business projection** over source-specific records:

```text
Domain Events ────────┐
Audit Events ─────────┤
Status History ───────┤
Notes ────────────────┤
Attachments ──────────┤
Workflow Runs ────────┤
Document Artifacts ───┼──→ Activity Timeline projection
Communications ───────┤
Delivery Attempts ────┘
```

Timeline entries retain source owner, source identity, tenant scope, event time, actor/correlation
metadata, and a link back to the owning read contract. They do not copy enough data to become a
second business authority, and timeline freshness never proves current authorization or delivery.

Notes, attachments, audit records, workflow runs, document artifacts, and communication attempts
remain separate capabilities even when the UI presents them together.

## 14. Security, tenancy, and localization

Every communication resource is tenant-scoped:

```text
template
context
recipient policy
sender identity
transport policy
asset
artifact
attempt
```

Tenant A cannot select Tenant B's template, sender, transport, artifact, or asset. Contexts are
minimized and sensitive data is not copied merely for convenience. Provider credentials stay in a
secret store and never enter context or template evaluation.

Locale and timezone are explicit context inputs. Formatters use declared locale/timezone policy,
never the worker machine's implicit timezone. Transactional/legal communication may override optional
preferences according to an owner-approved policy.

## 15. Transactional versus campaign communication

Transactional communication and marketing campaigns are separate capabilities:

```text
Communication Platform
├── Transactional
│   ├── accounting
│   ├── procurement
│   ├── workflow
│   ├── security
│   └── system
└── Campaign
```

Campaigns have different consent, segmentation, suppression, scheduling, analytics, and retention
semantics. They must not share a transactional `Communication` lifecycle merely because both use
email.

## 16. Workload and observability

Communication rendering and delivery are bounded asynchronous work. They use queue backpressure,
per-provider rate limits, bounded concurrency, priority lanes, retry budgets, and worker isolation
from HTTP, document rendering, and Process Runtime resources. Communication is never a mandatory
synchronous dependency of source-of-truth reads or writes; provider, queue, renderer, and artifact
failures remain local to the communication capability. See ./target/workload-isolation.md
and [ADR-0083](../decisions/archive/0083-enforce-non-interference-between-source-of-truth-and-derived-capabilities.md).

Useful metrics include:

```text
communication_created_total
communication_render_duration_ms
communication_queue_wait_ms
email_send_success_total
email_send_failure_total
email_retry_total
email_bounce_total
email_complaint_total
email_delivery_latency_ms
```

Labels remain bounded: communication type, channel, provider, tenant tier, and result. Email
addresses, invoice numbers, and communication IDs are not metric labels.

## 17. Current implementation boundary

The implementation provides renderer/provider-neutral foundation contracts, a
PostgreSQL attempt log, durable situation escalation e-mail behind an injected provider with operator
routes (§6.4), durable purchase order e-mail and payment reminders behind the same port (§6.5, §6.7), an SMTP relay adapter
and an e-mail worker that a deployment turns on (§6.8), an evaluation-only durable invoice preview,
and an isolated SMTP invoice adapter ([ADR-0149](../decisions/0149-evaluate-smtp-invoice-transport.md)). It does not add:

- a generic `chatter_messages` table;
- a relay, credentials, or a sender chosen for a deployment;
- a production route or worker for invoice e-mail;
- bounce handling;
- campaign/marketing behavior;
- a global Activity Timeline table;
- arbitrary HTML/JavaScript execution;
- direct domain-to-provider calls.

The append-only attempt log is `communication.delivery_attempts`, reached through the
`CommunicationAttemptLog` port ([ADR-0138](../decisions/0138-persist-the-communication-delivery-attempt-log.md)).
The frozen invoice preview and queued-delivery state are persisted separately for evaluation; they have
no production route or active delivery worker.

Future durable implementation must add the smallest owner-local persistence boundary, transactional
outbox integration through `framework/modules/messaging`, bounded jobs, idempotent delivery attempts, provider
adapters, webhook normalization, retention, and operational evidence in separate decisions.
