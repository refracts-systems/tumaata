# Entry deployment

This Compose profile is the executable self-hosted `entry + postgresql` path.
It starts PostgreSQL 19.0, applies migrations, then starts the API and worker.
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
- `TUMAATA_AUTH_PROFILE=transitional-local`
- `TUMAATA_TRANSITIONAL_USER_ACCOUNT_EMAIL=admin@example.test`

The local auth profile is explicit in Compose. Run the trusted bootstrap command against the
reachable database before using the local sign-in button; it creates the account, tenant, and
initial ERP authority.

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
