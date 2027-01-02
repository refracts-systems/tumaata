# External Integration Surface Architecture

> **Status:** Canonical target architecture
>
> **Owns:** external action/event contracts, connector boundaries, transport
> profiles, protocol normalization, integration authentication, delivery
> reliability, and Process Studio integration awareness.
>
> **Implementation status:** Partial. The repository has a provider-neutral 0.9
> reliability persistence proof and an isolated SMTP invoice evaluation adapter; production
> readiness remains gated by the evidence below.
>
> **Related documents**
>
> - Active architecture: [`./architecture-spec-v4.md`](./architecture-spec-v4.md)
> - Process Studio: [`./process-studio.md`](./process-studio.md)
> - Plugin trust: [`./plugin-architecture.md`](./plugin-architecture.md)
> - Messaging: [`./pgque-messaging.md`](./pgque-messaging.md)
> - Source-of-truth and derived-capability non-interference:
>   [`../decisions/0083-enforce-non-interference-between-source-of-truth-and-derived-capabilities.md`](../decisions/archive/0083-enforce-non-interference-between-source-of-truth-and-derived-capabilities.md)
> - Search architecture: [`./search-architecture.md`](./search-architecture.md)
> - External standards ADR: [`../decisions/0013-version-external-standard-adapters.md`](../decisions/0013-version-external-standard-adapters.md)
> - Integration profile ADR: [`../decisions/0019-adopt-integration-surface-profile.md`](../decisions/0019-adopt-integration-surface-profile.md)
> - Identity and principals: [`./identity-and-principals.md`](./identity-and-principals.md)
> - HTTP API boundary: [`./api.md`](./api.md)
> - Authorization: [`./authorization.md`](./authorization.md)
> - Roadmap: [`../roadmap/README.md`](../roadmap/README.md)

## Purpose

tumaata is integration-aware without turning Process Studio into a generic
integration canvas or exposing transport internals to business users.

External developers receive familiar, machine-readable HTTP and event contracts.
tumaata normalizes those contracts through a connector layer before Process
Studio can compose them.

External embedding, reranking, and model APIs are connector providers. Their credentials, data
handling, timeouts, retries, and failures remain in the integration boundary. Domain transactions do
not wait on them, and their output remains a rebuildable search projection governed by
[`search-architecture.md`](./search-architecture.md).

Provider/model adapters and persistence adapters are separate responsibilities. The
deliveries to applications (`application-deliveries-store.ts`) and the
provider-neutral reliability proof are each owned by a dedicated integration persistence adapter, the latter at
`framework/modules/integrations/src/reliability-store.ts`; such an adapter may use the foundation database capability and
integration-owned tables, but it must not import provider SDKs or execute provider calls. The
AI/provider boundary check allowlists only these explicit persistence seams; other provider/model
files remain unable to access private persistence.

```text
External Developer / Third Party
              |
              v
+---------------------------------------+
| Integration Surface                   |
|                                       |
| Actions  HTTPS + JSON + OpenAPI 3.2  |
| Events   CloudEvents 1.0.x over HTTPS |
|          AsyncAPI 3.1 catalog         |
| Auth     OAuth 2.0 + RFC 9700 BCP     |
| Errors   RFC 9457 Problem Details     |
+-------------------+-------------------+
                    |
                    v
              Connector Layer
                    |
                    v
+---------------------------------------+
| Process Studio                        |
|                                       |
| Domain capability                     |
| External connector action             |
| Domain event                          |
| External event                        |
+---------------------------------------+
```

The connector layer is the protocol boundary. The domain package remains the
semantic boundary.

## Golden Profile

The default external integration profile is:

```text
Commands/actions:
  HTTPS
  JSON
  OpenAPI 3.2.0

Events:
  HTTPS webhook or HTTPS event ingestion
  CloudEvents 1.0.x envelope
  AsyncAPI 3.1.0 machine-readable event contract

Authentication:
  OAuth 2.0
  RFC 9700 security best current practice

HTTP errors:
  RFC 9457 Problem Details
```

The [OpenAPI 3.2.0 specification](https://spec.openapis.org/oas/v3.2.0.html)
describes language-agnostic HTTP interfaces. The [AsyncAPI 3.1.0
specification](https://www.asyncapi.com/docs/reference/specification/v3.1.0)
describes message-driven APIs and remains protocol-agnostic. [CloudEvents
1.0](https://cloudevents.io/) supplies a standardized event envelope, not the
business meaning of the event. [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html)
is the OAuth 2.0 security best-practice baseline, while [RFC
9457](https://www.rfc-editor.org/rfc/rfc9457.html) defines Problem Details for
HTTP APIs.

The repository may support an older compatible toolchain during implementation,
but a compatibility exception must be explicit and must not silently redefine
this profile.

## Semantic Namespaces

External capabilities must not be represented as if they were domain facts.

```text
DomainAction
  Inventory.ReserveStock
  Accounting.PostJournal
  Sales.ConfirmOrder

ExternalAction
  Midtrans.CreatePayment
  DHL.CreateShipment
  Salesforce.CreateLead

DomainEvent
  inventory.stock_transfer.confirmed.v1
  accounting.journal.posted.v1

ExternalEvent
  com.midtrans.payment.settled
  com.dhl.shipment.delivered
```

The distinction is semantic, not merely visual. A connector action may cause a
domain command, but it does not become the owner of the domain invariant.

```text
ExternalAction
    |
    v
Connector adapter
    |
    v
Public domain contract
    |
    v
Owning domain invariant
```

An external event is normalized into a typed integration event before a domain or
Process Studio consumes it. External payload types must not leak into domain
public APIs or persistence models.

## External Actions

An external action is an allowlisted operation imported from an external HTTP
API or registered through a trusted connector contract.

Example source description:

```yaml
openapi: 3.2.0
paths:
  /payments:
    post:
      operationId: createPayment
  /payments/{id}/refund:
    post:
      operationId: refundPayment
```

The connector import flow is:

```text
Import OpenAPI description
        |
        v
Validate document, server, schemas, security, and operations
        |
        v
Allowlist safe operations
        |
        v
Map operation to ExternalAction contract
        |
        v
Declare scopes, idempotency, timeout, retry, and recovery
        |
        v
Publish connector action for Process Studio
```

The import process must reject or quarantine:

- internal/debug/admin operations not explicitly allowlisted;
- operations with missing authentication or scope mapping;
- schemas that cannot be decoded safely;
- unbounded file, payload, timeout, or retry behavior;
- operations that claim domain ownership;
- operations with no duplicate-request strategy when side effects are possible;
- operations whose response/error contract cannot be mapped to stable public
  integration failures.

External actions declare:

```text
connector_id
operation_id
version
stability
compatibility_range
input_schema
output_schema
failure_schema
required_scope
idempotency_strategy
timeout_policy
retry_policy
compensation_or_manual_recovery
```

An external action may be `non-reversible` even when the remote API exposes a
refund or cancellation endpoint. The connector must declare the explicit
compensation command and its authorization; Process Studio never guesses one.

## External Events

External systems may deliver events to tumaata over HTTPS. The preferred
wire envelope is CloudEvents 1.0.x.

```json
{
  "specversion": "1.0",
  "type": "com.midtrans.payment.settled",
  "source": "https://partner.example",
  "id": "evt_019af92",
  "time": "2026-08-03T08:31:00Z",
  "subject": "payment/pay_123",
  "datacontenttype": "application/json",
  "data": {
    "paymentId": "pay_123",
    "amount": 1500000
  }
}
```

CloudEvents is an envelope. The event catalog owns the business interpretation:

```text
ExternalEvent
  id
  version
  stability
  connector_id
  source
  payload_schema
  tenant_scope
  correlation_fields
  filterable_fields
  deduplication_key
  occurred_at_semantics
```

The ingestion path is:

```text
HTTPS request
    |
    v
authenticate and verify signature
    |
    v
validate CloudEvents envelope
    |
    v
validate connector event schema
    |
    v
deduplicate by connector/source/event identity
    |
    v
normalize to ExternalEvent
    |
    v
publish durable internal event / resume process wait
```

External event delivery must provide:

- signature or equivalent authenticity verification;
- bounded body and header limits;
- replay protection where the provider supports it;
- idempotent deduplication;
- retry-safe acknowledgment behavior;
- delivery log and correlation metadata;
- poison-event and dead-letter handling;
- redaction and retention policy.

## Events to Applications

An installed application can ask for released events and name the address they go to
([ADR-0312](../decisions/0312-tell-outside-applications-of-events-with-signed-deliveries.md)):

```json
{
  "scopes": ["sales.order.read"],
  "listens": ["sales.order.confirmed@1", "sales.delivery.shipped@1"],
  "deliverTo": "https://kurir.example.com/events"
}
```

It is told that something happened, and reads the rest through the API with its own rights:

```text
POST https://kurir.example.com/events
content-type: application/cloudevents+json
webhook-id: 019b7a3e-...          the same at each attempt, so a repeated one is known by it
webhook-timestamp: 1798812000     seconds, and new at each attempt
webhook-signature: v2a,<base64>   one for each key of the deployment, separated by spaces

{
  "specversion": "1.0",
  "id": "019b7a3e-...",
  "source": "urn:tumaata:tenant:<tenant id>",
  "type": "sales.order.confirmed@1",
  "subject": "sales.order/<order id>",
  "time": "2027-01-01T15:00:00.000Z",
  "datacontenttype": "application/json",
  "data": { "tenantId": "<tenant id>", "legalEntityId": "<legal entity id, or null>" }
}
```

The signature is `v2a` of [Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks): Ed25519 over the SHA-256 of
`<installation id>.<webhook-id>.<webhook-timestamp>.<body>`. `GET /applications/event-keys` has the public keys. An application refuses what is
older than five minutes, answers with a 2xx within 15 seconds, and does its work after that. Events can come twice and in another order.

| Event | `subject` | Needs | Read it at |
| --- | --- | --- | --- |
| `sales.order.confirmed@1` | `sales.order` | `sales.order.read` | `/sales/orders/<id>` |
| `sales.delivery.shipped@1` | `sales.delivery` | `sales.order.read` | `/sales/deliveries/<id>` |
| `procurement.purchase_order.confirmed@2` | `procurement.purchase_order` | `procurement.purchase_order.read` | `/procurement/purchase-orders/<id>` |
| `billing.invoice.issued@1` | `billing.customer_invoice` | `billing.document.read` | `/billing/documents/<id>` |
| `party.created@1` | `party.party` | `party.read` | `/parties/<id>` |

A module offers an event with `toApplications` in its catalog entry, and so does an extension. The subject is the object
of the event, and what it needs is the right that reads this object, both as the module declares them in its manifest
([ADR-0313](../decisions/0313-give-every-kind-of-thing-one-name-that-its-owner-declares.md)).

## Reports from Applications

An installed application can say something about a document of tumaata: a receipt beside an order, or a parcel that is held
([ADR-0315](../decisions/0315-let-an-outside-application-report-about-a-document.md)). Its manifest declares the kinds:

```json
{
  "scopes": ["sales.order.read", "application_reports.report.record"],
  "opensAt": "https://kurir.example.com",
  "reports": [
    {
      "kind": "shipment",
      "words": { "id": "Resi", "en": "Shipment" },
      "about": ["sales.delivery"],
      "flow": "order_to_cash"
    }
  ]
}
```

It sends the whole report as it is now, under its own number:

```text
PUT /application-reports
{
  "kind": "shipment",
  "number": "KC/0001",
  "about": { "type": "sales.delivery", "id": "<delivery id>" },
  "asOf": "2027-01-02T03:00:00Z",
  "state": "Paket tertahan",
  "link": "https://kurir.example.com/resi/KC-0001",
  "attention": "medium"
}
```

| Field | What it does |
| --- | --- |
| `kind` and `number` | Find the report again. The same one sent twice changes nothing. |
| `about` | A document of a chain. The application must be able to read it, and it never changes. |
| `asOf` | When this was true. An older report changes nothing, and the answer has what is stored. |
| `state`, `title`, `link` | What people read. The link must be on the server of `opensAt`. |
| `attention` | `low`, `medium`, or `high` opens the situation `application_report`. Without it, that one is resolved. |

`POST /application-reports/withdrawal` with the kind, the number, and `asOf` takes a report back. Situations follow with the next detection,
within five minutes. An application can have 500 reports that ask for somebody at the same time. When an administrator removes the
application, its last reports stay beside their documents without a link, and its situations are resolved.

## Letters and Tickets

A mail client that is open on a letter asks who wrote it, for the person in front of it
([ADR-0317](../decisions/0317-answer-who-wrote-a-letter-and-take-work-from-outside.md)):

```text
GET /documents/correspondents?email=rina@maju.example
```

| Field | What it has |
| --- | --- |
| `contacts` | At most 20 contact persons with exactly this address, each with its party. `more` says that there are others. |
| `customers` | At most 50 customers with this address, or whose contact has it, each with its legal entity. |
| `denied` | `party.party` or `sales.customer` when the person may not read that half. |

It needs `party.read`, `sales.customer.read`, or both. With a customer, the lists and the position of that customer are open as before.

When the helpdesk is part of the build, an application with `helpdesk.ticket.create` makes a ticket of the letter:

```text
POST /helpdesk/tickets
{
  "legalEntityId": "<legal entity of the customer>",
  "title": "Kertas datang basah",
  "customerId": "<partyId of the customer>",
  "sourceReference": "<Message-ID of the letter>"
}
```

The same reference again answers with the first ticket. `409` says that there is one which this person may not read.
`POST /documents/references` with the type `helpdesk.ticket` tells how it stands.

## AsyncAPI Role

AsyncAPI is a machine-readable catalog and contract for message-driven
integrations. It is not a transport and does not force tumaata to expose a
broker.

```text
CloudEvents
  = event envelope

HTTPS/Webhook
  = default delivery transport

AsyncAPI
  = event API description and catalog
```

An AsyncAPI document may describe HTTPS, Kafka, AMQP, WebSockets, or another
supported protocol through bindings. Process Studio sees the normalized
`ExternalEvent`; it does not see Kafka partitions, consumer groups, offsets,
AMQP exchanges, or provider-specific acknowledgment mechanics.

## Transport Adapters

The SMTP invoice adapter is an evaluation-only implementation of the foundation `EmailTransport`
port, selected by [ADR-0149](../decisions/0149-evaluate-smtp-invoice-transport.md). Each
submission uses a MIME `Message-ID` formed from the durable attempt UUID and the lowercase domain
of the validated sender address. The worker persists it before connecting to the relay, as required
by [ADR-0155](../decisions/0155-stage-invoice-delivery-with-restore-reconciliation.md). A relay can
rewrite this value. It is a search key for evidence, separate from the provider-assigned identifier
and the communication-level header. SMTP does not use it to deduplicate submissions.

Its TLS configuration and credentials are supplied by the integration boundary. It is not composed into
production and does not establish the Communication or renderer activation gates.

HTTPS + JSON is the universal public path. Additional protocols are connector
runtime adapters:

```text
OpenAPI / HTTPS
SOAP / WSDL
OData
gRPC
Kafka
AMQP
NATS
SQS / Pub/Sub / EventBridge
```

Their normalized output is still:

```text
ExternalAction
ExternalEvent
```

No transport-specific concept may become a Process IR primitive or leak into a
business domain contract.

### Protocol Selection

- **HTTPS + JSON:** default public integration surface;
- **OpenAPI:** action and HTTP interface description;
- **CloudEvents:** event envelope;
- **AsyncAPI:** message API/catalog description;
- **gRPC:** trusted, controlled, high-throughput, or streaming adapter;
- **Kafka/AMQP/NATS/cloud brokers:** connector transport, never Process Studio
  semantics;
- **SOAP/OData:** compatibility adapters for existing enterprise systems.

GraphQL is not the default external action contract. BPMN is not an integration
protocol. Neither replaces the typed connector boundary.

## Authentication and Authorization

Machine-to-machine connectors use OAuth 2.0 Client Credentials with explicit
scopes, for example:

```text
inventory:read
payment:create
payment:refund
shipment:create
```

An application that calls tumaata, instead of being called by it, signs its own tokens and is installed by an administrator
([ADR-0311](../decisions/0311-let-an-outside-application-sign-in-with-its-own-key.md)).

User-authorized applications use OAuth 2.0 Authorization Code with PKCE where
interactive delegation is required.

Connector authorization is separate from tumaata identity and domain authorization:

```text
Configured IdentityProvider OIDC/OAuth2 assertion
  -> who is the tumaata human or machine principal?

Connector OAuth scope
  -> may this connector call the integration endpoint?

tumaata capability + scope + relationship + domain policy + SoD
  -> may this tenant/principal perform the business action?
```

External identity-provider authentication is owned by the identity/authentication boundary, not by
the connector surface. The connector must not convert an OAuth scope, IdP organization, or provider
ACL into a domain capability. The owning domain still performs runtime authorization.

Tokens, client secrets, webhook secrets, and provider credentials must remain in
secret storage. They never appear in Process IR, catalog payloads, logs, public
DTOs, or audit bodies.

## Error Contract

External HTTP failures normalize to stable integration failures using RFC 9457
Problem Details at the transport boundary:

```json
{
  "type": "https://tumaata.example/problems/external-payment-declined",
  "title": "External payment declined",
  "status": 409,
  "detail": "The payment provider rejected the payment.",
  "instance": "/operations/op_01J..."
}
```

The connector preserves provider diagnostics internally but exposes only a
stable, redacted error contract to Process Studio and domain callers.

Business failures from the owning domain remain domain failures. The connector
must not translate every failure into a generic external error.

## Reliability and Compensation

External calls are not part of a PostgreSQL transaction. Connector actions must
declare:

```text
idempotency key
request timeout
retryable status classes
backoff and retry limit
provider response correlation
operation status
compensation or manual recovery
```

A committed external effect is handled like any other irreversible ERP effect:

```text
Create Payment
    |
    v
provider committed
    |
    v
later workflow failure
    |
    v
Refund Payment
or manual recovery
```

The connector never reports success merely because a request was sent. It must
represent accepted, committed, unknown, failed, and compensated states according
to the provider contract.

The bounded 0.9 reliability slice persists tenant-scoped replay records with normalized provider
status, retry/dead-letter state, redacted payloads, compatibility checks, payload limits, and
connector lag metrics. PostgreSQL writes use the foundation transaction boundary; the slice does not
claim a live provider adapter, cross-system exactly-once delivery, or production connector
activation.

## Connector Lifecycle

A connector definition must declare:

```text
stable connector id
connector version
provider and environment
protocol adapter
base URL / server identity
credential reference
supported actions and events
scopes
rate and payload limits
retry and timeout policy
webhook verification policy
compatibility range
```

Connectors may be implemented by:

- core integration adapters;
- trusted server plugins with declared capabilities;
- declarative connector configuration using approved adapters.

Arbitrary tenant code is not a connector implementation.

The current governance store durably records reviewed connector lifecycle, connector retirement,
delivery controls, and append-only audit entries with tenant scope, idempotency keys, and retention
horizons. It governs connector metadata only; it does not make a provider operation executable without
the existing action allowlist and runtime authorization.

## Process Studio Boundary

Process Studio may display:

```text
Business Capabilities
  Inventory.ReserveStock
  Accounting.PostJournal

Integrations
  Midtrans.CreatePayment
  DHL.CreateShipment

Events
  Inventory.StockTransferConfirmed
  Midtrans.PaymentSettled
```

It must not display or require:

```text
Kafka topic partition
consumer group
protobuf package
SOAP envelope details
raw OAuth token
provider database identifier
```

The canvas composes typed actions and events. Connector runtime owns protocol
translation, credentials, delivery, provider retries, and transport failures.
Domain packages own business meaning and invariants.

The current Process Studio bridge projects only PUBLIC, allowlisted external catalog entries into a
transport-free typed reference. It validates action input through side-effect-free simulation and
keeps the connector OAuth scope separate from tumaata domain authorization; the bridge never calls a
provider or executes a domain command.

## Security and Trust

- deny connector access by default;
- allowlist operations and events;
- scope connectors to tenant, organization, provider environment, and action;
- redact provider secrets and payloads;
- limit request size, response size, duration, rate, and concurrency;
- isolate provider retries from domain transactions;
- prevent connector adapters from mutating core tables;
- require review for trusted plugins that register connectors;
- keep declarative connectors within approved adapter capabilities;
- keep sandboxed connectors behind the later plugin trust gates.

## Non-Goals

- Kafka, gRPC, AMQP, or GraphQL as the universal external interface;
- a proprietary tumaata SDK as a prerequisite for integration;
- exposing connector protocol details as Process Studio nodes;
- treating external schemas as internal domain models;
- allowing external systems to define tumaata invariants;
- automatic compensation inferred from provider operation names;
- arbitrary scripts, SQL, or unrestricted HTTP actions;
- replacing domain actions with generic integration actions.

## Validation

The integration surface is ready for production use when:

- OpenAPI imports produce allowlisted, versioned ExternalAction contracts;
- CloudEvents ingestion verifies authenticity, schema, tenant scope, and
  deduplication;
- AsyncAPI documents describe message contracts without becoming transport truth;
- OAuth scopes and domain capabilities remain separate;
- RFC 9457 failures are redacted and mapped to stable integration errors;
- duplicate requests, provider timeouts, unknown outcomes, retries, and
  compensation/manual recovery are tested;
- connector adapters do not leak provider types or protocols into domains;
- Process Studio can compose external actions/events without seeing transport
  internals;
- tenant, secret, audit, and observability controls pass review.
