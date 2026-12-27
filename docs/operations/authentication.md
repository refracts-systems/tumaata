# Authentication Operations

**Status:** implemented boundary; provider deployment remains configuration-owned.

tumaata uses the provider-neutral boundary in
[ADR-0058](../decisions/0058-define-provider-neutral-identity-and-authentication-boundary.md). The
API accepts an OIDC/OAuth2 Authorization Code + PKCE profile from the deployment's provider: ZITADEL
when self-hosted, the customer's provider on Workers, and Clerk on the managed offering
([ADR-0169](../decisions/0169-select-the-identity-provider-by-deployment-model.md)). Provider claims never grant tenant membership or
capabilities.

## Local bootstrap

Apply migrations, then run:

```sh
pnpm exec varlock run -- pnpm run auth:bootstrap
```

The command is trusted and idempotent by tenant slug. It creates the initial UserAccount, tenant,
active membership, bootstrap capabilities, organization, legal entity, branch, accounting
configuration, and warehouse. Optional `TUMAATA_BOOTSTRAP_EXTERNAL_ISSUER` and
`TUMAATA_BOOTSTRAP_EXTERNAL_SUBJECT` bind an OIDC subject to that UserAccount. A provider subject
cannot create ERP authority by itself.

The entry Compose profile runs ZITADEL and starts tumaata with `oidc`; its
[README](../../deploy/entry/README.md#signing-in) has the first sign-in and how to use the same
ZITADEL with the API on the host.

ADR-0169 removes the `transitional-local` profile. The code, the browser tests, and `.env.schema`
still carry it for `pnpm run dev`; no deployment model selects it. While it lasts, `/document-designer` starts the local session by itself, without a sign-in screen. Under
`oidc` that page asks for a sign-in like every other.

## OIDC configuration

Set `TUMAATA_AUTH_PROFILE=oidc` and configure:

- `TUMAATA_OIDC_ISSUER_URL`;
- `TUMAATA_OIDC_AUDIENCE`;
- `TUMAATA_OIDC_CLIENT_ID`;
- authorization, token, and JWKS endpoints; and
- the browser redirect URI and scopes including `openid`.

`TUMAATA_OIDC_ALGORITHMS` lists the signatures accepted from the issuer, separated by spaces. It
defaults to `RS256`, which ZITADEL uses unless told otherwise, and takes `RS256`, `RS384`, `RS512`,
`ES256`, `ES384`, `ES512`, `EdDSA`, `ML-DSA-65`, and `ML-DSA-87`. The API does not start with any
other value. ML-DSA needs a runtime whose Web Crypto offers it, such as Node.js 24.

The adapter accepts JWT access tokens and validates issuer, audience, expiry, `nbf`, `iat`,
signature, and the issuer+subject mapping. It rejects RSA keys under 2048 bits and opaque access
tokens. After it reads the issuer's keys it waits ten seconds before an unknown key ID makes it read
them again. [ADR-0169](../decisions/0169-select-the-identity-provider-by-deployment-model.md) also
decides an emergency issuer and step-up checks; until the adapter implements them, those are
differences to close. Invalid assertions, provider
unavailability, disabled accounts, and ambiguous mappings fail closed.

## Browser flow

The SPA uses `/api/auth/config`, redirects through the configured provider with PKCE, exchanges the
callback code without storing credentials in `localStorage`, loads `/api/auth/session`, and lets the
user choose an accessible tenant. All business requests continue to send `x-tenant-id`; backend
authorization remains authoritative. Tenant switching re-reads the selected membership and direct
capabilities before remounting the tenant-scoped query runtime. A 401 clears in-memory credentials
and query caches before redirecting to `/login`.
