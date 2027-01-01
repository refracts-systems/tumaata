# Entry deployment

This Compose profile is the executable self-hosted `entry + postgresql` path.
It starts PostgreSQL 19.0, applies migrations, starts ZITADEL as the identity provider
([ADR-0169](../../docs/decisions/0169-select-the-identity-provider-by-deployment-model.md)), then
starts the API and the [workers](#workers). It does not serve the web application yet.
TigerBeetle settings are intentionally absent.

```sh
pnpm exec varlock run -- docker compose -f deploy/entry/compose.yaml config
pnpm exec varlock run -- docker compose -f deploy/entry/compose.yaml up
```

The PostgreSQL service is bound to `127.0.0.1:5433` so host or WSL development commands can use the
same local host port used by the Varlock schema.
This is a local/reference deployment artifact, not production HA evidence.
It does not provide PostgreSQL failover, workload isolation, backup automation, TLS, secrets
management, or a bounded staging cohort. Those remain requirements for the standard, scale, and
enterprise profiles.

The profile sets `PGDATA` to the existing named volume's mount path. If this deployment previously
initialized a PostgreSQL prerelease cluster, take a logical backup with the old server and restore it
into a fresh 19.0 cluster before switching the application connection.

The runtime selectors are explicit:

- `TUMAATA_DEPLOYMENT_PROFILE=entry`
- `TUMAATA_FINANCIAL_AUTHORITY=postgresql`
- `TUMAATA_AUTH_PROFILE=oidc`

## Signing in

ZITADEL answers at `http://localhost:8085`. The first start writes its master key, its cookie
secret, and a random administrator password to the `tumaata-entry-identity-secrets` and
`tumaata-entry-identity-login` volumes. It then registers tumaata as a public PKCE client and writes
the `TUMAATA_OIDC_*` settings the API reads to `tumaata-entry-identity-settings`. The account that
did this is deleted afterwards. The API shares the network of the `identity` proxy, so the issuer
has one address for the browser and for the API.

Create the first tenant once, then read the administrator's first password:

```sh
pnpm exec varlock run -- docker compose -f deploy/entry/compose.yaml run --rm bootstrap
pnpm exec varlock run -- docker compose -f deploy/entry/compose.yaml run --rm --no-deps identity-secrets node tooling/entry-identity.ts password
```

Start the web application with `pnpm --filter @tumaata/web run dev`, open `http://127.0.0.1:5173`,
and sign in as `admin@example.test`. ZITADEL asks for a new password. Set `TUMAATA_BOOTSTRAP_EMAIL`
before the first start to use another address. A person added in ZITADEL later has no access until
tumaata maps their issuer and subject to an account with a membership.

`bootstrap` also makes the accounts of the workers and writes the tenant they serve. Until it has run, they wait and
say so in their log.

To run the API from the source on the host instead, stop the one in Compose and take over its
settings, which hold no secret:

```sh
docker compose -p tumaata-entry stop api
pnpm exec varlock run -- docker compose -f deploy/entry/compose.yaml run --rm --no-deps identity-secrets cat /identity/settings/oidc.env >> .env.local
pnpm run dev
```

A profile started before ZITADEL was added keeps its accounts. Run `bootstrap` once more to map the
existing administrator to the ZITADEL account with the same e-mail address.

Before other people use ZITADEL:

- put it behind TLS on its own host name, and change the external domain, port, and scheme in
  `compose.yaml` together with the issuer and redirect addresses;
- replace the example password of `identity-postgres`;
- back up `identity-postgres` together with the master key, because one cannot be restored without
  the other;
- follow [ZITADEL's security advisories](https://github.com/zitadel/zitadel/security/advisories). 4.23.2 is the
  oldest version to run: earlier 4.x versions let somebody take over an account through an
  [e-mailed link](https://github.com/zitadel/zitadel/security/advisories/GHSA-96c5-qgp8-vc5r) or an
  [external provider](https://github.com/zitadel/zitadel/security/advisories/GHSA-p245-g2qx-8h8p). Upgrade the
  `zitadel` and `zitadel-login` images together. Dependabot looks on every weekday and opens a pull request in this
  repository for a new version. A deployment that already runs finds out by itself, once a day
  ([Upkeep](../../docs/operations/authentication.md#upkeep-of-the-sign-in-system)).
- write the day on which you made the database password in `TUMAATA_SECRET_DATES`, such as `database=2026-12-27`; and
- read [which secrets there are](../../docs/operations/secrets.md), what each may do, and how to replace it.

### New keys

This replaces every key between ZITADEL and tumaata. Do it once a year, and at once when somebody who could read them
leaves. Sign-in is away for some seconds, and people who are signed in stay so:

```sh
pnpm exec varlock run -- docker compose -f deploy/entry/compose.yaml run --rm --no-deps identity-secrets node tooling/entry-identity.ts rotate
pnpm exec varlock run -- docker compose -f deploy/entry/compose.yaml restart zitadel zitadel-login api sign-in-history upkeep
```

With `emergency.compose.yaml`, do the same with `emergency-secrets`, and restart `emergency-zitadel`,
`emergency-zitadel-login`, and `upkeep`.

### A locked account

Ten wrong passwords pause an account for a minute, later ones for longer, and the thirty-fifth locks it, also when a
stranger typed them ([ADR-0244](../../docs/decisions/0244-choose-who-needs-a-second-factor-and-pause-accounts.md)). Give
two people `authorization.sign_in_lock.open`, so that one can
[open the account](../../docs/operations/authentication.md#sign-in-rules) of the other. When nobody can sign in, the
operator unlocks an account; without an address it is the first administrator's:

```sh
pnpm exec varlock run -- docker compose -f deploy/entry/compose.yaml run --rm --no-deps identity-setup node tooling/entry-identity.ts unlock admin@example.test
```

The key for this, `operator.key` in the `tumaata-entry-identity-secrets` volume, can change any user in ZITADEL. The
API never sees it.

## Workers

| Service | What stops without it | Serves |
| --- | --- | --- |
| `event-worker` | [Events](../../docs/operations/event-delivery.md) wait, so an escalation causes no e-mail and [no application is told](../../docs/operations/event-delivery.md#tell-applications) | Every tenant |
| `worker` | Financial operations wait | The tenant of `bootstrap` |
| `situations-worker` | Nothing late is found or escalated, and quotations do not expire | The tenant of `bootstrap` |
| `email-worker` | Orders, reminders, and escalations are not sent | The tenant of `bootstrap` |

The first three start by themselves. E-mail needs a relay: set the variables of
[E-mail delivery](../../docs/operations/email-delivery.md), all but the tenant and the account, and start it with

```sh
pnpm exec varlock run -- docker compose -f deploy/entry/compose.yaml --profile email up
```

`bootstrap` makes two accounts in the first tenant, `situations-worker@<tenant>.invalid` and
`email-worker@<tenant>.invalid`, each with the rights its work needs. Nobody can sign in with them; leave it so, because
the first one holds rights to decide on access, which it needs to see what waits for a decision. When a log says
`situations worker may not read this type`, run `bootstrap` once more.

**A stack from before 2027-01-01:** run `bootstrap` once more, or `worker` waits. `WORKER_TENANT_ID` is not read here any more.

## Emergency sign-in

`emergency.compose.yaml` adds a second ZITADEL at `http://emergency.localhost:8086` for the time the first one is
down ([ADR-0239](../../docs/decisions/0239-admit-emergency-accounts-per-tenant.md)). It has its own database, keys,
and administrator, and it only lets people in with a security key or passkey. Name both files in every command:

```sh
pnpm exec varlock run -- docker compose -f deploy/entry/compose.yaml -f deploy/entry/emergency.compose.yaml up
pnpm exec varlock run -- docker compose -f deploy/entry/compose.yaml -f deploy/entry/emergency.compose.yaml run --rm --no-deps emergency-secrets node tooling/entry-identity.ts password
```

Add the emergency accounts in its console at `http://emergency.localhost:8086/ui/console`. The ID of a user there is
the `subject` that tumaata asks for; [Emergency sign-in](../../docs/operations/authentication.md#emergency-sign-in)
has the next steps. To see it work, stop the first one with `docker compose -p tumaata-entry stop zitadel`.

On one host both fail together. In production, run the second one somewhere else and set the
`TUMAATA_EMERGENCY_OIDC_*` values yourself.

## Upgrading a stack created under the former name

[ADR-0153](../../docs/decisions/0153-rename-the-runtime-identifiers-to-tumaata.md) renamed the
Compose project, its volume, and every `RITSEI_*` variable. The old names are not read.

1. Stop the old stack without `-v`: `docker compose -p ritsei-entry down`.
2. Rename the variables in your environment file from `RITSEI_` to `TUMAATA_`.
3. Create the new volume, still empty, and copy the old one into it. The old volume stays.

```sh
pnpm exec varlock run -- docker compose -f deploy/entry/compose.yaml create postgres
docker run --rm -v ritsei-entry_ritsei-entry-postgres:/from:ro -v tumaata-entry_tumaata-entry-postgres:/to node:24-slim cp -a /from/. /to/
```

A copied volume keeps its database name, so point `TUMAATA_ENTRY_DATABASE_URL` at `/ritsei`, or
rename the database yourself.

For a production deployment, use an image built from a reviewed source revision and replace the
example database credentials through the deployment secret mechanism. Do not add TigerBeetle
configuration unless the selected financial authority is `tigerbeetle` and its readiness gates have
passed.
