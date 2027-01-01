# tumaata

## Run your business. Design how it runs.

tumaata is an open-source ERP framework with a flagship ERP built on it. The
ERP uses the framework the same way a third-party module would
([ADR-0091](./docs/decisions/0091-adopt-framework-and-flagship-erp.md)).

tumaata is meant to give companies complete business capabilities while letting
them decide how those capabilities work together: explicit business rules and
invariants, governed processes, integrations, and extension modules on top of
one correct core.

> **Businesses should not be forced to follow the limitations of their
> software. Software should represent how a business actually works.**

## Status

tumaata is in active development and is not yet ready for production use.
**The target is to be ready for use in late Q1 2027.** This date is a target,
not a release commitment; sequencing and exit gates are in the
[roadmap](./docs/roadmap/README.md). What changed in each version is in the
[changelog](./CHANGELOG.md).

The repository holds the framework (`framework/`), the ERP modules
(`erp/modules/`: accounting, billing, communication, documents, insights,
inventory, Indonesian localization, onboarding, party, process, procurement,
product, sales, settlement, situations, and tax), and the web application
(`apps/web`). Current work is completing Order-to-Cash and Procure-to-Pay end
to end.

## Order, by Design.

The name comes from Javanese _tumata_, "set in order"
([the story, in Indonesian](./docs/product/name.md)).
Its product meaning is simple:

> **Order governed by correctness.**

Business complexity is unavoidable. Accidental complexity is not. tumaata makes
state, ownership, transitions, rules, authorization, and process behavior
explicit, structured, verifiable, and controllable.

## Three pillars

### Business applications

Accounting, sales, procurement, inventory, billing, and tax come first, built
around Order-to-Cash and Procure-to-Pay. Manufacturing, CRM, projects, and
commerce are planned after them.

### Process Studio (planned)

tumaata Process Studio will let teams model approvals, conditions, human tasks,
timers, events, integrations, subprocesses, compensation, and automation as
governed executable processes, not merely diagrams. It is deferred until
Order-to-Cash and Procure-to-Pay run end to end
([`process-studio.md`](./docs/architecture/process-studio.md)).

### Framework and modules

Stable contracts form the core. Modules, APIs, events, integrations,
permissions, and industry capabilities extend the edges without turning the
core into an unmaintainable fork.

Customization may extend behavior, but it must not invalidate business truth:

- accounting journals remain balanced;
- inventory workflows preserve stock invariants; and
- extensions remain inside authorization boundaries.

## Engineering principles

- explicit state and ownership;
- explicit invariants;
- deterministic transitions;
- server-side authority;
- auditability;
- composable capabilities;
- open integration standards; and
- durable business processes.

## Stack

TypeScript and [Effect](https://effect.website) v4 on the server; PostgreSQL 19
or later as the source of truth for all business state, the ledger included;
Drizzle for SQL construction and migrations; and a SolidJS 2.0 single-page web
application. The current runtime shape is in the
[architecture overview](./docs/architecture/overview.md).

[Alchemy](https://alchemy.run) Domain on Effect Cluster over PostgreSQL is
being adopted one phase at a time, so modules can model aggregates with
`decide` and `evolve` and state their rules as stories
([ADR-0124](./docs/decisions/0124-adopt-alchemy-domain-in-phases.md),
[roadmap](./docs/roadmap/alchemy-domain.md)). Until an aggregate's cutover, its
tables stay authoritative.

The financial ledger runs on PostgreSQL today, behind an engine-independent
`FinancialLedgerPort`. The plan is to move it to
[TigerBeetle](https://tigerbeetle.com), the designated ledger engine
([ADR-0092](./docs/decisions/0092-retain-tigerbeetle-as-designated-ledger-engine.md)),
to realize
["Just use TigerBeetle"](https://x.com/jorandirkgreef/status/2126912735514640486)
(Joran Dirk Greef). The cutover needs its own ADR and the financial readiness
gates in the [roadmap](./docs/roadmap/README.md); until then PostgreSQL is the
ledger authority.

## Deployment

tumaata runs in two places
([ADR-0164](./docs/decisions/0164-deploy-with-docker-and-cloudflare-workers.md)):

- **Docker, self-hosted.** [`deploy/entry`](./deploy/entry/README.md) starts
  PostgreSQL 19, migrations, the API, and the worker with Docker Compose. This
  is the path for the late Q1 2027 target; it is a reference deployment until
  the [production gates](./docs/roadmap/production.md) pass.
- **Cloudflare Workers (planned).** The API and web application on Workers,
  declared with Alchemy's infrastructure as code, with PostgreSQL still the
  source of truth for all business state. It is not built yet.

Deployment posture and profiles are in
[`docs/deployment/README.md`](./docs/deployment/README.md).

## Developer setup

Requires Node.js 24.22 or later and pnpm 12.14.0. Install dependencies with
pnpm:

```sh
pnpm install
```

Run the primary validation workflow:

```sh
pnpm run fmt:check
pnpm run lint
pnpm run check
pnpm exec varlock run -- pnpm run db:check
pnpm run db:migrate
pnpm run check:affected
pnpm run boundary:test
pnpm run boundary:lint
pnpm run fallow:audit
```

`pnpm run check:affected` runs only checks and tests affected by the current
worktree diff. Use `pnpm run test` for the full suite in CI or before release.

Fallow supplies generic dead-code, duplication, health, and boundary analysis:
use `pnpm run fallow` for the full scan, focused `pnpm run fallow:*` tasks for
review, and `pnpm run fallow:audit` for the baseline-backed changed-set gate.

`pnpm run db:generate`, `pnpm run db:check`, and `pnpm run db:migrate` use the
pinned Drizzle migration workflow and resolve `DATABASE_URL` through Varlock.
Use `.env.local` for machine-specific values; `db:generate` creates migration
files and `db:migrate` applies them.

PostgreSQL integration tests are skipped only when `DATABASE_URL` is unset. If
it is configured but the database is unreachable or invalid, the tests fail.

### Run locally

Start the API server in watch mode:

```sh
pnpm run dev
```

Start the web application in a second terminal:

```sh
pnpm --filter @tumaata/web run dev
```

Both read their environment through Varlock, so set `DATABASE_URL` in
`.env.local` first and apply migrations with `pnpm run db:migrate`.

## Documentation

- [Documentation index](./docs/README.md)
- [Product vision](./docs/product/vision.md)
- [Roadmap](./docs/roadmap/README.md)
- [Architecture overview](./docs/architecture/overview.md)
- [Active architecture specification](./docs/architecture/architecture-spec-v4.md)
- [Architecture decisions](./docs/decisions/README.md)
- [Contributing](./CONTRIBUTING.md)
- [Repository rules](./AGENTS.md)

## License

Copyright 2026-2027 Ricky Raihan Azhari. Licensed under the [Apache License 2.0](./LICENSE); copies
carry the [notice](./NOTICE). The copies in [`packages/`](./packages) keep the license of their authors, and each
build lists the licenses of the work of others that it contains. The license does not cover the tumaata name and logo.
