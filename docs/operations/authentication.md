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
them again. Invalid assertions, provider
unavailability, disabled accounts, and ambiguous mappings fail closed.

## A fresh sign-in for sensitive actions

`TUMAATA_STEP_UP=required` makes the API ask for a sign-in of the last five minutes with a second factor before it
pays, changes a bank account, opens or closes a period, reverses, or changes access
([ADR-0240](../decisions/0240-prove-a-fresh-sign-in-with-the-id-token.md)). It is `off` by default. Leave it off until the
web application can ask for that sign-in, or nobody can do these things from the screens. Before turning it on, have
the provider require a second factor from everybody.

## Sign-in rules

`GET /sign-in-rules` shows who needs a second factor, how many failed attempts pause and lock an account, and how long a
session lasts. `PUT /sign-in-rules` changes the first two. Both need `authorization.sign_in_rules.configure`
([ADR-0241](../decisions/0241-let-administrators-set-the-sign-in-rules.md),
[ADR-0244](../decisions/0244-choose-who-needs-a-second-factor-and-pause-accounts.md)).

```json
{
  "secondFactor": {
    "requiredFor": "some",
    "teamIds": [],
    "roleIds": [],
    "trustedNetworks": ["203.0.113.0/24"]
  },
  "failedAttempts": { "pauseAfter": 10, "lockAfter": 35 }
}
```

- **`requiredFor`** is `nobody`, `some`, or `everyone`. With `some`, the chosen teams and roles need a second factor
  everywhere, and with trusted networks so does anybody who signs in from outside them. Others get 403
  `second_factor_required` with `setUpUrl`, where they add one; then they sign in again.
- **`failedAttempts`** pauses an account for 1, 5, 15, 30, and then 60 minutes: at `pauseAfter` failures and after every five
  more. At `lockAfter` it stays locked. `null` never pauses or locks.

This needs `TUMAATA_ZITADEL_RULES_KEY`, which the entry profile makes by itself. Without it the customer keeps the
rules in their own provider. Do not give the API a broader account in ZITADEL.

- **A locked account:** `GET /sign-in-locks` lists the paused and locked ones, and `POST /sign-in-locks/{userAccountId}/open`
  opens one within seconds. Both need `authorization.sign_in_lock.open`. Ask the owner first whether the failures were
  theirs. The operator has [`unlock`](../../deploy/entry/README.md#a-locked-account) for when nobody can sign in.
- **`some` and the pauses need the `sign-in-history` process.** While it is stopped, paused accounts stay closed and new
  sign-ins of people who need a second factor get 503. The API logs `a sign-in was not copied from the identity provider`.
- **Trusted networks need a reverse proxy that sets `X-Forwarded-For` itself.** Try it before trusting one: sign in with a
  false `X-Forwarded-For` and look at `ip_address` in `"authorization".sign_in_sessions`.
- **Before going over to the customer's own provider,** set `requiredFor` to `nobody`.
- **The length of a session** is changed in ZITADEL's console: the check lifetimes under the login policy, and the
  access and ID token lifetimes under the OIDC settings. Keep them equal.
- **A ZITADEL set up earlier** keeps its old values. Set these in its console: a lock after ten attempts, unknown user
  names ignored, and eight hours for the lifetimes above.
- **When a change seems to do nothing,** look for a login policy on the organization, which goes first, and for
  `API_CACHE_ENABLED=false` on the sign-in pages.

## Sign-in history

`pnpm run sign-in-history` copies sign-ins, wrong passwords, wrong second factors, locks, and unlocks from ZITADEL every
two seconds ([ADR-0242](../decisions/0242-copy-the-sign-in-history.md)). It needs `DATABASE_URL`, the `TUMAATA_OIDC_*` values,
and `TUMAATA_ZITADEL_HISTORY_KEY`. The entry profile starts it. It also ends the pauses of accounts and makes
the later locks. Give the key to this process only: it can read password hashes and change every user. One process serves every tenant.

`GET /sign-ins` lists the newest first, 100 at a time. `userAccountId` and `kind` limit it, and `after` takes the last ID
of the page before. It needs `authorization.sign_in_history.read`. Give that to the service account of the situations
worker too (the entry profile does), or nobody is told when twenty sign-ins fail within ten minutes. That situation says that somebody may be
guessing passwords: look at which accounts it was, and call their owners.

Everything older than 90 days is removed. After a failed pass the log says `sign-in history pass failed`, and the next one
reads what was missed.

## Upkeep of the sign-in system

`pnpm run upkeep` checks once a day ([ADR-0243](../decisions/0243-watch-the-sign-in-system-and-its-secrets.md)):

- **ZITADEL:** whether [its security notices](https://github.com/zitadel/zitadel/security/advisories) name a version newer
  than the one in `TUMAATA_ZITADEL_IMAGE`. A `high` or `critical` one is told the same day, and the others on the first
  day of the next month. The process needs to reach `api.github.com`. Set
  `TUMAATA_ZITADEL_ADVISORIES=off` where it may not, and follow the notices yourself.
- **Secrets:** whether one is nearly a year old. The entry profile writes down when it made its keys. Write down the
  others in `TUMAATA_SECRET_DATES`, such as `database=2026-12-27 smtp=2026-12-27`.

`GET /upkeep` shows the answers to whoever has `authorization.upkeep.read`, and a situation tells them when something is
due. The service account of the situations worker needs the capability too. An answer older than three days counts as
due, so a stopped check is noticed. When the deployment has several tenants, only the log says it (`upkeep is due`).

## Emergency sign-in

[ADR-0239](../decisions/0239-admit-emergency-accounts-per-tenant.md) lets a few named people in while the
provider is down. Set every `TUMAATA_EMERGENCY_OIDC_*` value, named like the ones above, or none. The issuer must
fail apart from the normal one: another host, database, and administrator, and only security keys as the second
factor. The entry README has [a second ZITADEL](../../deploy/entry/README.md#emergency-sign-in) that is set up this way.

There are no screens yet, so these are API calls with a normal session and an `x-tenant-id` header:

1. Give `authorization.emergency_sign_in.configure` to at least two people, and
   `authorization.emergency_sign_in.review` to whoever must hear of every use. The service account that runs the
   situation sweep needs the review capability too, or nobody is told.
2. `POST /emergency-sign-in/accounts` with `userAccountId`, `subject`, and `reason` designates a colleague.
3. That colleague reads `GET /emergency-sign-in/own-account`, compares the subject with their account at the
   emergency issuer, and accepts it with `POST /emergency-sign-in/own-account/accept`.
4. `GET /emergency-sign-in/setup` answers `enough: true` once two accounts are accepted. Try it before you need it.

In an outage the sign-in page leads to the emergency issuer by itself, within ten seconds. People who are signed in
the normal way keep working until the API's copy of the provider's keys is five minutes old.

When the provider answers but nobody can sign in, somebody who is still signed in opens a window
(`POST /emergency-sign-in/window` with `hours` and `reason`). The web application cannot choose the emergency issuer
during a window yet. Until it can, or when nobody is signed in, stop the provider: then the emergency path opens.

Afterwards, `GET /emergency-sign-ins?toReview=true` lists what waits, and `POST /emergency-sign-ins/{id}/review`
answers it.

## Browser flow

The SPA uses `/api/auth/config`, redirects through the configured provider with PKCE, exchanges the
callback code without storing credentials in `localStorage`, loads `/api/auth/session`, and lets the
user choose an accessible tenant. All business requests continue to send `x-tenant-id`; backend
authorization remains authoritative. Tenant switching re-reads the selected membership and direct
capabilities before remounting the tenant-scoped query runtime. A 401 clears in-memory credentials
and query caches before redirecting to `/login`.
