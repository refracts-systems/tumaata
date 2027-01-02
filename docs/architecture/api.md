# HTTP API Security and Authorization Boundary

> **Status:** Canonical
>
> **Owns:** HTTP authentication, trusted principal construction, tenant-context
> resolution, request authorization order, transport failures, and API-side
> security boundaries.
>
> **Implementation status:** The baseline boundary is implemented. The PostgreSQL 19 procurement
> read-your-writes route is opt-in and remains non-GA.
>
> **Related documents**
>
> - Active architecture: [`./architecture-spec-v4.md`](./architecture-spec-v4.md)
> - Identity and principals: [`./identity-and-principals.md`](./identity-and-principals.md)
> - Authorization: [`./authorization.md`](./authorization.md)
> - Frontend: [`./frontend.md`](./frontend.md)
> - Integration surface: [`./integration-architecture.md`](./integration-architecture.md)
> - Effect HTTP decision:
>   [`../decisions/0012-use-drizzle-schema-flow-and-effect-http.md`](../decisions/0012-use-drizzle-schema-flow-and-effect-http.md)

## Request pipeline

Every protected request follows one owner-controlled path:

```text
HTTP request
   ↓
authenticate with the tumaata auth boundary
   ↓
construct validated human/service/process/delegated Principal
   ↓
decode bounded route, headers, and payload
   ↓
resolve the untrusted tenant selector through tumaata membership
   ↓
check the precomputed permission matrix
   ↓
check organizational scope
   ↓
check object relationship through the tumaata AuthZ abstraction
   ↓
validate domain policy and current business state
   ↓
evaluate Separation of Duties
   ↓
execute the owning public command/query
   ↓
record safe authorization and business audit evidence
```

Authentication, coarse capability authorization, object authorization, and domain validity are
separate decisions. A later decision cannot be inferred from an earlier one.

### Transport resource limits

The global API boundary rejects malformed `Content-Length` values and request bodies larger than
1 MiB before route decoding. Oversized requests return `413 request_body_too_large`; malformed
lengths return `400 invalid_content_length`. Route schemas add bounds for identifiers, strings,
collections, and other domain-specific input values.

An installed application may send 600 requests a minute, and 100 at once after it was quiet. More is answered with `429 too_many_requests`
and `Retry-After`. People have no such limit in tumaata; the network in front of it protects the API from floods.

## Authentication boundary

The API accepts only an OIDC/OAuth2 access token from the deployment's IdentityProvider: ZITADEL when
self-hosted, the customer's provider on Workers, and Clerk on the managed offering ([ADR-0169](../decisions/0169-select-the-identity-provider-by-deployment-model.md)).
The tumaata authentication adapter validates issuer, audience, signature, lifetime, and required
subject semantics before constructing a Principal.

An installed application is the one exception: it signs a short token of its own, which the API checks against the public key that an
administrator approved ([ADR-0311](../decisions/0311-let-an-outside-application-sign-in-with-its-own-key.md)).

An endpoint takes a token of an application that acts for a person only when it has `.annotate(ForPeople, true)`. Mark one only when it checks a
capability that applications can have, and never when it answers with what is somebody's own.

The API does not trust raw provider claims as ERP authority. Provider-specific SDK types, claims,
keys, tokens, and failure payloads stay below the public API and domain contracts.

Machine-to-machine requests use explicit `ServicePrincipal` context. They do not become human users
and do not receive administrative capabilities implicitly.

## Tenant resolution

`x-tenant-id`, a tenant URL segment, cookie, payload field, or IdP organization claim is an
**untrusted tenant selector**. The server must independently:

1. validate its shape;
2. resolve the tumaata tenant;
3. require an active tumaata membership;
4. derive the tenant-scoped capability and scope context;
5. enforce PostgreSQL tenant constraints and RLS where applicable.

A request must never query a tenant before this context is resolved. Tenant selection is not tenant
authorization.

## Authorization order

The API invokes public tumaata domain services, which use the Authorization module abstraction. The API must
not call a relationship provider directly and must not implement business policy in handlers.

```text
Identity
  -> Capability
  -> Scope
  -> Object relationship
  -> Domain policy
  -> SoD
  -> Allow or deny
```

The permission matrix is the cheap coarse-grained gate. It does not prove access to a particular
record. Resource routes must close the BOLA class of bugs by applying tenant, scope, relationship,
and owner-domain checks to the requested object.

Queries use owner-controlled server-side filters, candidate-resource lookup, batch relationship
checks, or an approved authorization projection. They must not fetch all records and filter them in
the application after unauthorized rows have crossed the data boundary.

## Procurement read-your-writes transport

The procurement purchase-order create route may return an opaque `x-tumaata-consistency-token`
response header when the opt-in PostgreSQL 19 pilot is configured. The purchase-order read route
accepts the same header as an optional request header. The token is transport metadata, not an
authorization credential or domain data.

Create-side capture is best effort because the create command is not idempotent. A read with a token
waits on the approved replica before opening its read transaction; invalid, expired, mismatched, or
unavailable consistency state fails closed and never falls back to the primary. A read without a
token remains on the approved primary path.

## Transport failures

The API keeps these outcomes distinct:

```text
400 -> the request does not fit the contract; the answer names each refused part (ADR-0292)
401 -> missing, invalid, or expired authentication
403 -> authenticated but not authorized, or `step_up_required`: sign in again and repeat (ADR-0240)
404 -> safe resource-not-found response where existence must not be disclosed
409 -> business, concurrency, or idempotency conflict
503 -> unavailable authentication/authorization dependency or canonical service
```

Provider outages, stale relationship state, unknown authorization results, and missing tenant
context never become `ALLOW`. The response must not expose raw SQL, provider errors, policy internals,
credentials, or sensitive existence signals.

## Explainable denials

High-risk decisions return or record a safe explanation envelope such as:

```text
allowed
reason
capability
resource
scope
relationshipResult
businessPolicyResult
sodResult
policyVersion
grantVersion
requestId
```

The transport may expose a user-safe reason and remediation text. Raw relationship-provider tuples,
private policy expressions, internal database details, and sensitive object existence remain protected.

## Commands, queries, and audit

Commands carry idempotency, correlation, causation, and principal provenance. Queries remain
current-authority checks when the result is sensitive; projection membership or search rank is not
authorization evidence.

Authorization decision evidence is not a replacement for owner-local business history. The audit
boundary in ADR-0037 governs retention, redaction, and business-fact authority.

## Frontend boundary

Frontend route guards, hidden controls, disabled buttons, cached permission matrices, and IdP claims
are UX aids only. The backend repeats current authentication, tenant, capability, relationship,
domain-policy, and SoD checks. Tenant switching invalidates tenant-scoped server-state caches and
never reuses authorization results across tenants.

## Non-goals

This document does not define provider schemas, ERP capability ownership, relationship-provider
schemas, business invariants, or database table layout. Those remain below the API boundary.
