# Identity and Principal Architecture

> **Status:** Canonical
>
> **Owns:** External authentication and IAM boundaries, internal account mapping,
> principal kinds, session and revocation semantics, tenant-context resolution,
> and actor/delegation provenance.
>
> **Implementation status:** Target boundary. The current local auth/session
> implementation remains unchanged until a later implementation phase.
>
> **Related documents**
>
> - Active architecture: [`./architecture-spec-v4.md`](./architecture-spec-v4.md)
> - API boundary: [`./api.md`](./api.md)
> - Authorization: [`./authorization.md`](./authorization.md)
> - Integration surface: [`./integration-architecture.md`](./integration-architecture.md)
> - Scope and identity model:
>   [`../decisions/0021-define-p0-scope-and-identity-model.md`](../decisions/0021-define-p0-scope-and-identity-model.md)
> - Approval resolvers and the membership manager:
>   [ADR-0174](../decisions/0174-narrow-approval-steps-with-resolvers.md)
> - User-account lifecycle:
>   [`../decisions/0030-user-account-lifecycle-and-tenant-membership.md`](../decisions/0030-user-account-lifecycle-and-tenant-membership.md)
> - Provider by deployment model:
>   [ADR-0169](../decisions/0169-select-the-identity-provider-by-deployment-model.md)
> - IdentityProvider boundary:
>   [`../decisions/0058-define-provider-neutral-identity-and-authentication-boundary.md`](../decisions/0058-define-provider-neutral-identity-and-authentication-boundary.md)

## Position

tumaata does not implement a second IAM product. tumaata consumes a configured provider-neutral
**IdentityProvider** using OIDC/OAuth2 as the external identity contract. Each deployment model has
one provider ([ADR-0169](../decisions/0169-select-the-identity-provider-by-deployment-model.md)):

| Deployment model | Identity provider |
| --- | --- |
| Self-hosted Docker | ZITADEL, run by the operator |
| tumaata on Workers in the customer's Cloudflare account | The customer's OIDC provider |
| Tumaata-managed offering | Clerk, run by Tumaata |

Every provider is reached through OIDC only; no provider SDK, session token, or organization model
enters the web application, the API contract, or a domain. A SAML-only directory signs in through
an OIDC broker: ZITADEL, Clerk, or the customer's own. tumaata remains the owner of ERP account
mapping, tenant membership, authorization, business policy, and audit evidence.

Authentication answers:

```text
Who presented a valid identity assertion?
```

Authorization answers:

```text
What may that principal do in this tenant and against this resource?
```

A valid external assertion never grants an ERP capability by itself.

## Ownership split

```text
Configured IdentityProvider
  -> OIDC/OAuth2 assertion validation, provider session/credential operations,
     human and machine authentication

tumaata OIDC adapter
  -> validates ZITADEL, customer-provider, and Clerk tokens against one contract

tumaata identity
  -> internal UserAccount, external-subject mapping, account status,
     and tumaata account lifecycle

tumaata party
  -> PartyRepresentation and party-side identity relationships

tumaata auth boundary
  -> assertion validation, provider error mapping, request Principal,
     revocation handling, and authentication middleware

tumaata authorization
  -> tenant membership, roles, capabilities, grants, scopes, relationship checks,
     SoD, domain-policy coordination, final decision, and explanation
```

Provider SDKs, issuer metadata, signing keys, client secrets, and provider-specific response types
remain inside the selected authentication adapter or composition root. They are not public domain
contracts.

## External subject mapping

An external subject from the selected IdentityProvider is mapped to a tumaata `UserAccount` using at
least:

```text
issuer + subject
```

A person may give their account a display name; until then screens show their e-mail. Only the person
sets it, because one account may be a member of several tenants. Names are not unique, so every list of
people returns the e-mail too. Records and grants keep the account ID, never the name.

Email, display name, organization name, or a provider-local numeric ID is not an internal identity
key. One external subject maps deterministically to one tumaata account within the declared issuer
scope. Mapping conflicts fail closed and are handled as identity-configuration failures, not as a
new authorization grant.

Provider organizations, projects, groups, roles, and claims do not implicitly become tumaata tenants,
roles, capabilities, scopes, or grants. Any mapping is an explicit tumaata-controlled provisioning or
configuration operation.

## Principal kinds

tumaata carries principal kind and provenance explicitly:

```text
HumanPrincipal
ServicePrincipal
ProcessPrincipal
DelegatedPrincipal
```

A request context preserves, where applicable:

```text
principalId
principalKind
issuer and subject reference
session or token provenance
initiator
current actor
effective execution principal
delegated authority
correlationId
causationId
tenant selection
```

A `ProcessPrincipal` identifies durable execution and does not grant capabilities. A
`DelegatedPrincipal` records both the effective actor and the delegating authority. Impersonation is
never inferred from a token claim or hidden in a replacement user ID.

## Session and revocation

The API profile is:

```text
OIDC/OAuth2 assertion from the selected IdentityProvider
  -> tumaata authentication adapter
  -> validated tumaata Principal
```

The selected provider owns interactive sessions and the credential lifecycle. tumaata has no local
or BFF session profile and no password, MFA, or long-lived credential authority of its own. A
deployment without a configured OIDC provider does not start.

These rules from [ADR-0169](../decisions/0169-select-the-identity-provider-by-deployment-model.md) complete the profile:

- **Emergency issuer.** Each deployment also trusts one emergency OIDC issuer, apart from its
  provider, that signs only the tenant's designated emergency accounts (at least two, held by named
  people with hardware-key MFA). It is accepted only while the provider is unavailable or an
  emergency window is open, and every use is audited and notified
  ([ADR-0239](../decisions/0239-admit-emergency-accounts-per-tenant.md)).
  - The provider is unavailable when the API cannot read its key set. The answer is kept for ten seconds.
  - A designation belongs to one tenant and opens only that tenant. Another person makes it, and the member accepts
    it while signed in the normal way. Subjects of this issuer are never in the global subject mapping.
  - Each token is recorded for each tenant it enters before the request goes on, and somebody else reviews it.
  - An emergency sign-in has the person's own grants. It cannot designate, accept, open a window, or review.
- **Step-up.** A sensitive action needs a sign-in of the last five minutes with a second factor
  ([ADR-0240](../decisions/0240-prove-a-fresh-sign-in-with-the-id-token.md)). The web application proves it once
  with the ID token of that sign-in (`POST /auth/step-up`), and the proof counts for the access token it was sent
  with. The endpoint carries the mark `NeedsStepUp`; without a proof it answers 403 `step_up_required` and does
  nothing. Paying, party bank accounts, opening and closing a period, reversals, and changes to roles, grants, or
  emergency accounts are marked. `TUMAATA_STEP_UP` turns it on, and is off until the web application can ask.
- **Sign-in rules.** An administrator decides who needs a second factor and how many failed attempts pause and then lock
  an account ([ADR-0241](../decisions/0241-let-administrators-set-the-sign-in-rules.md),
  [ADR-0244](../decisions/0244-choose-who-needs-a-second-factor-and-pause-accounts.md)). The provider enforces a second
  factor for everybody and the first lock. For some people tumaata checks the second factor at each request, and it ends
  the pauses. It changes the rules only in a ZITADEL run beside it, while the deployment has one tenant, with a
  key that reaches policies and no user. A session lasts eight hours there.
- **Algorithms.** Each issuer has a configured algorithm allow-list; the token header never chooses
  it, and `none`, `HS*`, and RSA keys under 2048 bits are rejected. ML-DSA-65 (RFC 9964) is the
  target for every issuer, and an issuer's classical algorithms leave its list in the change that
  adds ML-DSA. Every hop that carries a token or JWKS uses TLS 1.3 with hybrid `X25519MLKEM768`.

Authentication caches are bounded and versioned. Revocation-sensitive commands and reads require
current tumaata account status and membership; stale or unavailable revocation evidence fails closed.
Disabling a tumaata account denies new authorization and invalidates its tumaata access even when the
external provider still reports the subject as active.

## Tenant context

Tenant IDs from headers, URLs, cookies, token claims, external-provider organizations, and client
payloads are untrusted selectors. tumaata resolves the selected tenant through its own membership and
scope contracts:

```text
untrusted tenant selector
  -> validate identifier
  -> load active tumaata membership
  -> resolve tenant-scoped capability and scope
  -> continue to authorization
```

No IdP organization claim, session, or provider relationship bypasses tumaata membership. PostgreSQL
composite keys and RLS remain defense in depth and an independent tenant boundary.

## Machine identities

### Applications of others

An outside application is installed in one tenant and signs its own tokens
([ADR-0311](../decisions/0311-let-an-outside-application-sign-in-with-its-own-key.md)). tumaata keeps its public keys and what an
administrator approved. At each request it reads both, so a removal holds at once. A token looks like this:

```text
header   typ: tumaata-application+jwt   alg: EdDSA | ES256 | ML-DSA-65   kid: a key of the manifest
claims   iss: the installation id       aud: tumaata   iat, exp: at most 300 seconds apart
```

Each request also names the tenant in `x-tenant-id`, and any other tenant is refused. The Principal has the installation id as
`userAccountId` and `application` as `authentication`. An application has no membership, no session, and no tenant of its own to choose.

With `sub`, the id of an account, the application acts for that person, who agreed to it before
([ADR-0316](../decisions/0316-let-an-outside-application-act-for-a-person-who-agreed.md)). The Principal is then the person, with `delegated` as
`authentication` and the installation as `applicationId`. Without a consent in force, an active membership, and an open account, the
token is refused.

It can also be told of events, which tumaata signs: see
[Events to Applications](./integration-architecture.md#events-to-applications).

### Machines of the operator

Machine identities are explicit `ServicePrincipal` values. They use the selected IdentityProvider's
machine credentials/client authentication, map to a tumaata service identity, and receive only named
business capabilities such as:

```text
sales.order.import
customer.sync
```

A machine identity is not mapped to an administrator role by default. Human delegation, if allowed,
requires an explicit contract, expiry, scope, separation-of-duties evaluation, and audit provenance.

## Provisioning and deprovisioning

External-provider provisioning signals may create or update an external-subject mapping, but tumaata
owns:

- internal `UserAccount` status;
- tenant membership and suspension, and the membership's manager;
- capability, role, grant, and scope assignment;
- PartyRepresentation through the `party` owner;
- removal and cross-tenant effects.

Provisioning is idempotent. A partial account/membership sequence remains inaccessible until the
required tumaata membership is present. No provider group is silently promoted to ERP authority.

Directory provisioning over SCIM 2.0 is an optional trusted server plugin, off by default
([ADR-0169](../decisions/0169-select-the-identity-provider-by-deployment-model.md)). It calls the
provisioning commands above; a directory group grants a membership, or a team membership
([ADR-0171](../decisions/0171-add-teams-as-recipients-of-role-grants.md)), only through a
tenant-kept mapping and never a capability. Without it, administrators manage accounts and memberships in
tumaata, and the per-request status and membership check still denies a disabled account.

A tenant membership may name one other membership in the same tenant as its manager
([ADR-0174](../decisions/0174-narrow-approval-steps-with-resolvers.md)). Identity owns the fact. An
administrator sets it with `identity.membership_manager.set`, or the directory plugin maps it from
the directory's manager attribute through the tenant-kept mapping. A membership cannot name itself,
the manager must be an active membership of the same tenant, and a directory value that points
elsewhere leaves the field unset. The fact grants nothing: the Approvals `direct_manager` resolver
reads it to narrow who may decide a step. A later HR extension sets it through Identity's public
command instead of keeping a second one.

## Failure behavior

```text
invalid or missing assertion        -> 401
valid identity, denied tumaata authz -> 403 or safe 404 policy
selected provider unavailable       -> typed unavailable response; never allow
stale revocation or tenant mapping  -> fail closed for sensitive work
```

Raw provider errors, tokens, claims, signing details, and credentials never enter public DTOs,
process definitions, audit payloads, or domain failures.

## Non-goals

This document does not define:

- ERP roles, capabilities, grants, or business policies;
- object relationship policy implementation;
- domain invariants such as amount, inventory, or fiscal-period rules;
- a general audit storage schema;
- a second local IAM or password system.

Those concerns remain owned by [`authorization.md`](./authorization.md), the owning domain, and the
accepted audit boundary in
[`../decisions/0037-define-p3-audit-event-and-delivery-boundary.md`](../decisions/0037-define-p3-audit-event-and-delivery-boundary.md).
