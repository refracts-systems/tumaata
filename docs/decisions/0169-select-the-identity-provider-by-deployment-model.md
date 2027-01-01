# ADR-0169: Select the Identity Provider by Deployment Model

- Status: Accepted
- Date: 2026-12-10
- Implementation: Partial
- Implemented in: `74ef2a4c` (2026-09-19)
- Amends: ADR-0058 (the recommended adapter and the transitional local profile)
- Compatible with: ADR-0030, ADR-0164, ADR-0167
- Supersedes: None
- Amended by: ADR-0171 (a mapped directory group may also add a team membership), ADR-0239 (how emergency
  accounts are admitted), ADR-0240 (how a fresh sign-in is proved),
  ADR-0311 (an installed application signs its own tokens)
- Superseded by: None
- Changes: `docs/architecture/identity-and-principals.md`, `docs/architecture/api.md`,
  `docs/architecture/authorization.md`,
  `docs/architecture/architecture-spec-v4.md`, `docs/architecture/overview.md`,
  `docs/architecture/architecture-enforcement.md`, `docs/operations/authentication.md`,
  `docs/deployment/README.md`, `ARCHITECTURE.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Identity and principals: [`../architecture/identity-and-principals.md`](../architecture/identity-and-principals.md)
> - Identity boundary: [`./0058-define-provider-neutral-identity-and-authentication-boundary.md`](./0058-define-provider-neutral-identity-and-authentication-boundary.md)
> - Deployment targets: [`./0164-deploy-with-docker-and-cloudflare-workers.md`](./0164-deploy-with-docker-and-cloudflare-workers.md)
> - Deployment models: [`./0167-select-search-by-deployment-model.md`](./0167-select-search-by-deployment-model.md)

## Context

ADR-0058 makes OIDC/OAuth2 the identity contract and keeps tumaata the owner of account mapping,
membership, and authorization. It names ZITADEL as a recommended adapter and keeps a transitional
local session profile for migration and BFF use. It does not say which provider each deployment
uses.

ADR-0167 lists three operating models: Docker run by the customer, the application in the customer's
Cloudflare account, and a service operated by Tumaata on the Docker target of ADR-0164. Each model
has a different owner for the identity service:

- a self-hosted operator runs every service next to tumaata, including the identity provider;
- a customer running tumaata on Workers already has a Cloudflare account and usually a company
  directory, and ZITADEL does not run on Workers; and
- in the managed offering, Tumaata operates identity for every customer.

The OIDC adapter in `erp/runtime/` validates RS256 JWT access tokens, issuer, audience, lifetime, and
the issuer and subject mapping. The `transitional-local` profile signs a configured account in without
a provider.

Enterprise customers add two requests to a security review. Their directory may speak only SAML 2.0,
and they expect accounts to be created and disabled from that directory, usually over SCIM 2.0.
Building either into tumaata would make every deployment carry them, including a self-hosted
installation that only signs in through ZITADEL.

Three risks follow from failing closed on one external provider. When the provider is down, nobody
can sign in, including the people who must close a period or release a payment. A token that is
minutes or hours old authorizes a payment as readily as a fresh one. On the managed offering, Clerk
holds identity data outside Tumaata's infrastructure and is priced per active user.

Token signatures are the last piece. RFC 9964, published in May 2026, defines ML-DSA (FIPS 204)
signatures for JOSE as ML-DSA-44, ML-DSA-65, and ML-DSA-87. As of this decision ZITADEL, Clerk, and
Microsoft Entra ID still sign tokens with classical algorithms by default. The adapter accepts RS256
only.

## Decision

1. **One identity provider per deployment model.** Every deployment authenticates people and
   machines through an OIDC/OAuth2 provider, validated by the tumaata OIDC adapter
   (`TUMAATA_AUTH_PROFILE=oidc`):

   | Deployment model | Identity provider | Operated by |
   | --- | --- | --- |
   | Self-hosted Docker | ZITADEL | The operator, next to tumaata |
   | tumaata on Workers in the customer's Cloudflare account | The customer's OIDC provider, such as ZITADEL, Microsoft Entra ID, Google Workspace, or Okta | The customer |
   | Tumaata-managed offering | Clerk | Tumaata |

2. **Providers stay behind OIDC.** tumaata reaches each provider, Clerk included, only through OIDC:
   discovery, Authorization Code with PKCE, and JWT access tokens that meet the adapter contract. No
   provider SDK, session token, or organization model enters the web application, the API contract,
   or a domain. Provider organizations, roles, and claims never become tenants, memberships, or
   capabilities; ADR-0058 keeps that authority in tumaata.

3. **No local or BFF session profile.** The `transitional-local` profile is removed. tumaata keeps no
   password, session, or credential authority of its own on any deployment model. A deployment that
   has no OIDC provider configured does not start.

4. **The provider is configuration.** The choice lives in the composition root and the deployment
   configuration, as ADR-0058 requires. Moving a customer between models changes the issuer, and the
   issuer and subject mapping is updated through provisioning; tumaata authorization does not change.

5. **SAML stays in the identity provider.** tumaata speaks OIDC only. A customer whose directory
   speaks only SAML 2.0 connects it to an OIDC broker, which signs the person in and issues the OIDC
   token tumaata validates:
   - self-hosted: ZITADEL, with the customer's directory as a SAML identity provider;
   - on Workers: the customer's own broker, such as ZITADEL, or its directory's OIDC endpoint; and
   - managed: Clerk, with the customer's directory as a SAML connection.

6. **Directory provisioning is an optional extension.** SCIM 2.0 provisioning is a trusted server
   plugin (`plugin-architecture.md`), off by default. It receives users and groups from the
   customer's directory and calls the tumaata provisioning commands: map an external subject,
   disable an account, and end a membership. A directory group grants a membership only through a
   mapping the tenant administrator keeps in tumaata, and never a capability by itself. Without the
   plugin, administrators manage accounts and memberships in tumaata, and the per-request check of
   account status and membership still denies a disabled account. The plugin is built when a named
   customer requires SCIM.

7. **The core carries no enterprise-only weight.** A deployment that uses ZITADEL or its own OIDC
   provider, with no SAML directory and no SCIM, configures the OIDC profile and nothing else.

8. **An emergency issuer for each deployment.** Besides its provider, each deployment trusts one
   emergency OIDC issuer that signs only designated emergency accounts:
   - self-hosted: a separate ZITADEL instance or organization run by the operator;
   - on Workers: an emergency issuer the customer names, held apart from its directory; and
   - managed: a ZITADEL instance operated by Tumaata, apart from Clerk.

   Each tenant designates at least two emergency accounts, held by named people with hardware-key
   MFA. tumaata accepts the emergency issuer only for those accounts, while the normal provider is
   unavailable or the tenant administrator has opened an emergency window. Every sign-in through it
   writes an audit event and notifies the tenant's security contacts. tumaata still keeps no password
   or session of its own.

9. **Step-up for sensitive capabilities.** A capability declares whether it needs a fresh, strong
   sign-in. For those capabilities, tumaata accepts a token only when `auth_time` is at most five
   minutes old and `amr` or `acr` shows multi-factor authentication. Otherwise the request fails with
   a typed `StepUpRequired` error, and the web application signs the person in again with
   `max_age` and `acr_values` and repeats the request. The first such capabilities are approving and
   releasing payments, changing a bank account of a party, closing or reopening a fiscal period,
   reversing a posted document, and changing roles, grants, or emergency accounts.

10. **Clerk holds identity only, and Tumaata keeps the way out.** On the managed offering, Clerk
    holds sign-in data (name, email, credentials, and MFA factors) and no ERP data. A managed customer
    whose law or contract forbids identity data with Clerk, such as under Indonesia's personal data
    protection law or the GDPR, signs in through the Tumaata-operated ZITADEL issuer instead; one
    deployment trusts both issuers, and each tenant names its issuer. Moving tenants from Clerk to
    ZITADEL adds the new issuer and remaps each account's issuer and subject through provisioning, so
    rising per-user cost never locks the offering in.

11. **Post-quantum by default where it exists, ML-DSA for tokens.**
    - **Transport now.** Every connection that carries a token or a JWKS uses TLS 1.3 with the hybrid
      `X25519MLKEM768` key exchange: browser to edge, API to provider discovery and JWKS, and API to
      PostgreSQL. This protects tokens in transit against recording today and decrypting later.
    - **Signatures.** The adapter accepts ML-DSA-65 and ML-DSA-87 (RFC 9964) alongside classical
      algorithms. Each issuer has an algorithm allow-list in configuration; the token header never
      chooses the algorithm, and `none`, `HS*`, and RSA keys under 2048 bits are rejected.
    - **Cut-over.** ML-DSA-65 is the target for every issuer. ZITADEL and the emergency issuer sign
      with ML-DSA-65 as soon as the deployed ZITADEL release offers it. Clerk and customer issuers
      move when their provider issues ML-DSA. Each issuer's allow-list drops its classical algorithms
      in the same change that adds ML-DSA, so no issuer accepts both for longer than one key
      rotation.
    - **Size.** An ML-DSA-65 signature is 3,309 bytes. Tokens travel only in the `Authorization`
      header and stay in memory in the browser, never in a cookie, so the size fits.

## Alternatives Considered

- **ZITADEL on every model.** It does not run on Workers, and on the managed offering Tumaata would
  operate one more stateful service for every customer.
- **Clerk on every model.** Clerk is a hosted service, so a self-hosted installation would send its
  sign-in outside the operator's infrastructure, and a Workers customer could not use its own
  directory. ADR-0058 also rejects a single required provider.
- **SAML in tumaata.** A second sign-in protocol with XML signature validation in the API, which
  every broker named above already provides.
- **SCIM in the core.** Every deployment would expose and secure a provisioning endpoint that most
  of them never use.
- **A local break-glass password in tumaata.** It would recreate the second credential authority
  this decision removes; an emergency issuer keeps every sign-in on OIDC and audited.
- **Step-up for every request.** People would sign in again all day; freshness matters only where
  one action moves money, closes books, or changes who may act.
- **Wait for ML-DSA before changing anything.** Recorded traffic can be decrypted later, so hybrid
  key exchange protects tokens now, while signatures only need to resist forgery at the time they
  are checked.
- **Hybrid ML-DSA and ECDSA token signatures.** `draft-ietf-jose-pq-composite-sigs` is still an
  Internet-Draft; the adapter adds it only after it becomes an RFC and a provider issues it.
- **Keep the transitional local profile for development.** It keeps a second credential authority in
  the code and in the default environment, and local development can run ZITADEL in Compose instead.

## Consequences

- The entry Compose profile in `deploy/entry/` gains a ZITADEL service and starts tumaata with the
  `oidc` profile.
- The `transitional-local` profile still exists in `erp/runtime/config.ts`, `erp/runtime/api/api.ts`,
  `erp/runtime/api/handlers.ts`, `.env.schema` (as the default), `deploy/entry/`, and the browser
  test fixtures. Removing it, together with the ZITADEL Compose service and a test OIDC issuer for
  the browser tests, is a difference to close.
- The OIDC adapter needs conformance tests against ZITADEL, Clerk, and at least one customer
  directory provider, since ADR-0058 requires them for each supported adapter.
- A customer with a SAML-only directory configures a SAML connection in ZITADEL or Clerk; tumaata
  configuration does not change.
- The SCIM plugin needs a provisioning contract in `identity`, idempotent by external subject, and
  conformance tests against the directories of its first customer.
- A Workers customer configures its own provider before first sign-in; the deployment guide names
  the issuer, audience, client, and redirect settings it needs.
- The adapter validates RS256 only today. It needs a per-issuer allow-list, ML-DSA-65 and ML-DSA-87
  verification, a second trusted issuer for emergency accounts, and `auth_time`, `amr`, and `acr`
  checks. The capability declaration needs a step-up flag, and the web application needs the
  re-authentication flow for `StepUpRequired`.
- Hybrid `X25519MLKEM768` needs a TLS library that offers it on each hop; each deployment checks its
  edge, its Node.js or Workers runtime, and its PostgreSQL build, and records any hop that cannot yet
  negotiate it.
- Before a managed customer is onboarded, Tumaata records which issuer the tenant uses and why.

## Implementation status

Compared with the code on 2026-12-27.

- [x] Sign-in and token checks through an OIDC provider
- [ ] Removal of the `transitional-local` profile, which is still the default of `pnpm run dev` and the browser tests (decision 3)
- [x] ZITADEL beside the application in the Docker deployment (decision 1)
- [x] Emergency issuer and accounts (decision 8), without screens; ADR-0239 has the details
- [ ] A fresh, strong sign-in for sensitive actions (decision 9): built in the API and off, because the web application cannot ask for one yet; ADR-0240 has the details
- [x] An algorithm list for the issuer, with ML-DSA-65 and ML-DSA-87 (decision 11)
- [ ] Hybrid key exchange checked on every hop (decision 11)
- [ ] ML-DSA tokens in the web application, which refuses an access token over 4,096 characters (decision 11)
- [ ] SCIM, when a named customer requires it (decision 6)
