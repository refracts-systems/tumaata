# ADR-0164: Deploy with Docker and Cloudflare Workers

- Status: Accepted
- Date: 2026-12-06
- Implementation: Partial
- Implemented in: `d3f0e665` (2026-08-19), `74ef2a4c` (2026-09-19)
- Amends: None
- Compatible with: ADR-0041, ADR-0091, ADR-0124
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0166 (decision 3, custody of original internal-document files on Cloudflare)
- Changes: `README.md`, `docs/deployment/README.md`, `docs/roadmap/production.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Deployment posture: [`../deployment/README.md`](../deployment/README.md)
> - Production roadmap: [`../roadmap/production.md`](../roadmap/production.md)
> - Entry profile: [`../../deploy/entry/README.md`](../../deploy/entry/README.md)
> - Alchemy adoption: [`./0124-adopt-alchemy-domain-in-phases.md`](./0124-adopt-alchemy-domain-in-phases.md)

## Context

tumaata runs today as Node.js processes against PostgreSQL 19: the API
(`erp/runtime/api/mod.ts`, on `@effect/platform-node`), the worker (`erp/runtime/worker/mod.ts`),
and the migrator. The worker polls the job table and outbox on an interval and calls
`runFinancialOperationOnce` and `runSituationsJobsOnce`. Invoice rendering runs in an isolated
child process (`invoice-render-isolated.ts`). The `entry + postgresql` profile in
`deploy/entry/compose.yaml` starts all of these with Docker Compose. It is a reference artifact, and
the production track (P0 to P2) turns it into a supported profile.

The maintainer has set the direction: tumaata should be ready for use in late Q1 2027, and it should
run in two places:

- on an operator's own machine or server with Docker; and
- on Cloudflare Workers.

`docs/deployment/README.md` already says that tumaata does not lock operators into one topology.
ADR-0124 surveyed Alchemy beyond its Domain package. It named Alchemy's infrastructure as code the
lowest-risk Alchemy feature, because it touches no business rule. It left adopting it to a separate
ADR. This is that ADR.

A Workers deployment changes the host, not the data model. A Worker has no long-lived process and
no child processes, and it reaches PostgreSQL over TCP sockets, normally through a connection pool
such as Hyperdrive. Its CPU time per request is limited. The current API, worker, and renderer
assume a Node.js process, so they need work to run there.

## Decision

1. **Two deployment targets, one codebase.** tumaata supports a Docker target and a Cloudflare
   Workers target from the same source revision. A third host is added only by a new ADR.

2. **Docker comes first and carries the late Q1 2027 target.** The Docker target is the existing
   `entry + postgresql` Compose profile. Readiness for use means passing the production track
   gates P0 to P2 for this profile. The Workers target does not gate that date.

3. **PostgreSQL stays the only source of truth on both targets.** Business state, the ledger, the
   outbox, and the job table stay in PostgreSQL 19 or later. Workers KV, D1, R2, Queues, and Durable
   Objects may hold delivery state, caches, or files that can be rebuilt. They never hold a fact that
   PostgreSQL does not have, and no write goes to both PostgreSQL and one of them.

4. **Hosting stays in composition roots.** Only the composition roots under `erp/runtime/` and
   their adapters may import Workers, Durable Object, Hyperdrive, or Node.js host APIs. Framework and
   domain code stays host-neutral, as `AGENTS.md` already requires for Durable Object APIs. A
   Workers entry point builds the same `serviceLayers` and HTTP API as the Node.js entry point, with
   a different server and PostgreSQL client.

5. **Background work on Workers drains the same tables.** On Workers, Cron Triggers call the same
   run-once functions the Node.js worker calls on its interval, within the leases and fencing that
   already make a second runner safe. Work is split so that one run fits the Worker CPU limit. A
   job that does not fit, and isolated invoice rendering, which needs a child process, runs in a
   container next to the Workers deployment until a Workers-native path passes the same
   conformance tests.

6. **Alchemy infrastructure as code declares the Workers stack.** The Workers target, its
   PostgreSQL connection, its Cron Triggers, its container, and preview environments are declared
   with Alchemy (`alchemy`), with infrastructure state kept in PostgreSQL (`postgresState()`). The
   Docker target keeps `deploy/entry/compose.yaml`. It moves to Alchemy only if that removes a
   duplicated definition.

7. **Alchemy Domain runners are decided before they reach Workers.** ADR-0124 runs Alchemy Domain on
   Effect Cluster, whose runners are long-lived. Before an aggregate that has cut over to Alchemy
   Domain is served from Workers, its review document says where its runners live on that target.
   Until then, the Workers target serves only table-backed aggregates.

## Alternatives Considered

- **Docker only.** It is the simplest option and already works. The maintainer wants a
  serverless option without a machine to run, and Workers gives one close to Indonesian users.
- **Workers only.** It rules out self-hosting and on-premise installations, which ERP customers
  ask for, and the renderer cannot run there today.
- **Workers with Durable Objects or D1 as the store.** It breaks PostgreSQL as the single source of
  truth and the ledger rules in `financial-ledger.md`.
- **Another serverless host (AWS Lambda, Fly Machines).** Alchemy supports these too. Workers was
  chosen by the maintainer, and one serverless target is enough until a named user needs another.
- **Infrastructure as code with Terraform or Pulumi.** Both work, but they would add a second
  language and state model. Alchemy is a TypeScript and Effect program like the rest of the
  repository, and it keeps its state in PostgreSQL.

## Consequences

### Positive

- Self-hosting stays first-class, and the existing Compose profile becomes the supported path.
- Operators get a target that needs no server to run.
- Host code is kept in one place, which keeps framework and domain code portable.

### Negative

- A second entry point for the API and a scheduled drain have to be built and kept in step with the
  Node.js ones.
- The Workers target needs a container for rendering and long jobs, so it is not purely
  serverless at first.
- Two targets mean two sets of install and upgrade rehearsals.

### Risks

- Hyperdrive support for PostgreSQL 19 and the `postgres` driver on Workers is not yet verified.
  If either fails, the Workers target stops at the conformance gate below.
- Per-request PostgreSQL connections can exhaust the server's connection limit without a pool.
- The ledger is planned to move to TigerBeetle (ADR-0092). Its Node.js client is a native addon,
  which a Worker cannot load. When that cutover comes, the Workers target reaches the ledger through
  the container or a service, and the cutover ADR decides which.
- A Cron Trigger drain adds up to one minute of delay to background work compared with the
  Node.js worker's one-second interval.

## Validation

- **Docker:** the production track gates P0 to P2 pass for `entry + postgresql`.
- **Workers:** the API integration tests pass against a Workers build through its PostgreSQL
  connection. The run-once job and outbox tests pass when driven by the scheduled handler. A
  rehearsed install and upgrade of the Alchemy stack is recorded the same way as P1.
- No check rejects Workers imports today. The change that adds the Workers entry point also adds a
  `boundary:lint` rule that rejects `cloudflare:` and Workers type imports outside `erp/runtime/`.

## Related Documents

- [`../deployment/README.md`](../deployment/README.md)
- [`../roadmap/production.md`](../roadmap/production.md)
- [`../architecture/financial-ledger.md`](../architecture/financial-ledger.md)
- [`../architecture/state-and-consistency.md`](../architecture/state-and-consistency.md)
- [`./0124-adopt-alchemy-domain-in-phases.md`](./0124-adopt-alchemy-domain-in-phases.md)

## Implementation status

Compared with the code on 2026-12-25.

- [x] The Docker target with Compose
- [ ] Its production gates P0 to P2 in the [production track](../roadmap/production.md)
- [ ] The Cloudflare Workers target (decisions 4 to 7)

### Trial of 2027-01-01

Outside the repository, the routes of the current API ran in `workerd` 2026-12-17, the runtime of Workers, behind a
small entry point and without the page with the API reference. They used
PostgreSQL 19.0 over a direct TCP connection. It signed in, created and read a party, and one pass of the event
delivery committed. The first answer came 0.4 seconds after the start, and a request took 30 to 60 ms. Hyperdrive was
not part of the trial.

What the trial and a reading of the code found:

- The API bundle is 8.2 MB, of which 5.2 MB is the page with the API reference. Without it, it is 3.0 MB (0.8 MB compressed).
- `makeApiRoutes` shares a file with the Node.js server, so a Workers entry point loads both.
- The document engine cannot start from bytes: Workers refuse to compile WebAssembly at run time. One render needs 268 MB
  or more (ADR-0287), and an isolate has 128 MB. Rendering therefore needs the container of decision 5.
- Reading an XLSX file starts a child process, which Workers do not have. It belongs in the same container.
- The locks are transaction-level, and settings are local to a transaction, as connection pooling requires.
- The job, situation, and e-mail passes serve one tenant from `WORKER_TENANT_ID`. A schedule that serves every tenant has
  to go through them.
- The Compose profile started the financial worker only, for a tenant that did not exist. Since the same day it starts
  the event, situations, and e-mail workers too, and `bootstrap` tells them the tenant. It does not serve the web
  application yet.
