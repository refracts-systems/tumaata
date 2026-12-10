# ADR-0169: Select the Identity Provider by Deployment Model

- Status: Accepted
- Date: 2026-12-10
- Amends: ADR-0058 (the recommended adapter and the transitional local profile)
- Compatible with: ADR-0030, ADR-0164, ADR-0167
- Supersedes: None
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
