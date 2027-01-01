# Deployment Notes

> **Status:** Reference operational note
>
> This document summarizes deployment posture. Canonical runtime semantics remain owned by the
> linked architecture documents.
>
> **Related documents**
>
> - Canonical architecture:
>   [`../architecture/architecture-spec-v4.md`](../architecture/architecture-spec-v4.md)
> - PostgreSQL architecture:
>   [`../architecture/postgresql-19-architecture.md`](../architecture/postgresql-19-architecture.md)
> - Logical database and physical placement:
>   [`../decisions/0067-separate-logical-database-and-physical-data-placement.md`](../decisions/0067-separate-logical-database-and-physical-data-placement.md)
> - Search architecture:
>   [`../architecture/search-architecture.md`](../architecture/search-architecture.md)
> - Analytics architecture:
>   ../architecture/target/analytics-architecture.md
> - Workload isolation:
>   ../architecture/target/workload-isolation.md
> - Stateful runtime:
>   ../architecture/target/runtime-architecture.md
> - State and consistency:
>   [`../architecture/state-and-consistency.md`](../architecture/state-and-consistency.md)
> - Messaging: [`../architecture/pgque-messaging.md`](../architecture/pgque-messaging.md)
> - Durable execution:
>   [`../architecture/durable-execution.md`](../architecture/durable-execution.md)
> - External integrations:
>   [`../architecture/integration-architecture.md`](../architecture/integration-architecture.md)
> - Financial staging infrastructure selection:
>   ../financial/staging-infrastructure-selection.md
> - Frontend: [`../architecture/frontend.md`](../architecture/frontend.md)

## Topology Posture

tumaata does not lock operators into one deployment topology. A small installation may colocate
logical roles and use PostgreSQL directly. A larger installation may use reviewed replicas or
independently scale approved runtime components. Partitioning, sharding, and multi-region canonical
writes remain separately gated placement strategies, not default deployment freedoms.

The architecture standardizes the minimum semantics needed to preserve correctness, not a mandatory
vendor product, process count, node count, region layout, or scaling strategy. Infrastructure may be
replaced or omitted when its required semantics remain satisfied.

Domain contracts, entity addresses, events, persistence schemas, and Process IR must not expose
node, region, WorkloadCell, shuffle shard, executor, pool, PostgreSQL shard, cache product, runtime
adapter, fleet, bucket, or deployment topology.

A colocated deployment may use logical workload classes and bounded semaphores, but it must not claim
physical non-interference. A hard-isolation claim requires named disjoint resources, bounded shared
dependencies, separate credentials and paths where applicable, and executable overload evidence.

## Layer Responsibilities

| Layer                      | Minimum architectural requirement                                                                                                    | Deployment freedom                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| Frontend and static assets | Typed API boundary; no ownership of authorization or business invariants                                                             | Local static server, CDN, or independently scaled asset hosting                          |
| Thin workload router       | WorkloadCell routing and bounded ingress; no business mutation, PostgreSQL transaction, or primary credential                                | Colocated edge role or independently scaled router with protected command ingress        |
| API and domain services    | Stateless by default; typed commands; authorization and tenant scope enforced before mutation                                        | One process or many replicas behind a load balancer                                      |
| PostgreSQL                 | Canonical business facts, transactions, constraints, history, and audit                                                              | Direct connection, pooling, replicas, or partitioning; sharding only after ADR-0067 and reviewed evidence, hidden behind the kernel |
| Read replicas              | Staleness must be explicit; read-your-writes requires the deferred ADR-0039 consistency-token and activation gates; never validate an invariant from replica state | Optional and independently scaled per read workload |
| Projection query plane     | Bounded, authorized, rebuildable reads; hard-isolated routes have no primary credential or primary fallback                         | Colocated logical role, separate process, replica, or independent projection store       |
| Stateful Entity Runtime    | Optional active ownership and entity-local serialization; never canonical authority by itself                                        | Local adapter, distributed adapter, or disabled per entity category                      |
| PgQue                      | Committed-event stream and fan-out; publication remains atomic with the canonical mutation                                           | Consumers may be colocated or independently scaled                                       |
| Job workers                | Leased, scheduled, prioritized single-consumer work with retries and observable lifecycle                                            | Colocated workers or separate worker pools                                               |
| Durable workflow           | Persisted checkpoints, retries, compensation, recovery, and audit correlation                                                        | Compatibility job layer or `pg_durable` after its production gates pass                  |
| Cache                      | Disposable or rebuildable acceleration only; never the sole correctness, authorization, lock, balance, stock, or idempotency barrier | No cache, in-process cache, distributed cache, CDN cache, or browser query cache         |
| Search index               | Exact and structured PostgreSQL first; ranked, vector, and external projections remain rebuildable and non-authoritative             | Primary, stale-tolerant replica, PostgreSQL extension, or external engine after gates    |
| Analytics store            | Rebuildable projection governed by analytics-architecture.md; no write-back or authority | PostgreSQL reporting, isolated projection store, OLAP provider, or historical table format after gates |
| External connectors        | Typed, authenticated, idempotent boundary with timeout, retry, provider status, and recovery                                         | Colocated adapters or separately deployed connector workers                              |
| Observability              | Correlation, metrics, logs, traces, and alerts without becoming business authority                                                   | Any approved telemetry backend or local tooling                                          |

## Cache Rules

A cache is an optimization layer, not an ERP authority.

- Cache loss, eviction, duplication, or temporary unavailability must not corrupt canonical state.
- Cache keys and invalidation must preserve tenant scope and contract or projection versions.
- Critical idempotency outcomes remain stored by the owning domain; a cache may only accelerate
  their retrieval.
- Authorization decisions, balances, available stock, fiscal locks, and uniqueness checks must be
  revalidated at their authoritative boundary when correctness depends on current state.
- Committed events may provide cache invalidation hints, but consumers remain idempotent and
  tolerate delayed or repeated invalidation.
- Every cache-backed read needs a safe source-of-truth fallback or an explicit availability failure;
  stale data must not silently authorize or commit a transition.
- Frontend server-state caching improves responsiveness but never replaces API validation,
  authorization, or transaction checks.

Redis or another distributed cache is therefore optional. It should be introduced only when a
measured latency, throughput, or fan-out problem cannot be solved acceptably with bounded in-process
caching, PostgreSQL indexes, or query improvements.

## Search Deployment

Search begins on PostgreSQL with exact indexes, structured filters, and built-in text search. A
PostgreSQL-native BM25 or vector extension remains optional and must support PostgreSQL 19, the
selected hosting profiles, safe migration and recovery, and bounded OLTP impact before production
use.

Search may move to a stale-tolerant PostgreSQL replica or external engine when measured isolation,
scale, or feature requirements justify it. The query contract does not expose that move. Global
search and embeddings remain rebuildable projections; current authorization and business actions
return through the owning domain.

Search connection pools, workers, replicas, and external nodes share explicit capacity and freshness
budgets. They may fail or degrade without changing canonical facts or starving invariant-sensitive
transactions. Hard-isolated routes do not fall back to the primary. Detailed search rules are owned
by [`../architecture/search-architecture.md`](../architecture/search-architecture.md); global
non-interference rules are owned by
../architecture/target/workload-isolation.md.

## Identity Deployment

Each deployment model has one OIDC/OAuth2 identity provider
([ADR-0169](../decisions/0169-select-the-identity-provider-by-deployment-model.md)):

| Deployment model | Identity provider | Operated by |
| --- | --- | --- |
| Self-hosted Docker | ZITADEL | The operator, next to tumaata |
| tumaata on Workers in the customer's Cloudflare account | The customer's OIDC provider | The customer |
| Tumaata-managed offering | Clerk | Tumaata |

Every model runs `TUMAATA_AUTH_PROFILE=oidc` with a configured issuer, audience, client, and redirect.
A SAML-only directory connects to the provider as a SAML connection, and SCIM provisioning is an
optional plugin. Each deployment also names an emergency OIDC issuer for designated emergency
accounts, and every hop that carries a token uses TLS 1.3 with hybrid `X25519MLKEM768`. There is no
local or BFF session profile. The entry Compose profile runs ZITADEL; the `transitional-local` code
that remains serves only `pnpm run dev` and is still to be removed. Provider rules are in
[`identity-and-principals.md`](../architecture/identity-and-principals.md).

## Analytics Deployment

Analytics begins with one measured, owner-approved PostgreSQL projection. An `entry` deployment may
colocate it but cannot claim physical isolation. Larger profiles may separate query and async
processes, credentials, pools, and stores; an external OLAP provider, historical table format, or
embedded execution engine remains optional and must pass the canonical provider gates.

A hard-isolated analytic query process receives no command credential or hidden fallback path. A
provider outage returns only the route's declared stale/degraded result or typed unavailability.
Deployment profiles do not select a provider or grant a projection business authority. Detailed
fact, metric, freshness, rebuild, and provider rules are owned by
../architecture/target/analytics-architecture.md.

## Database Scaling

PostgreSQL optimization remains independent from Stateful Entity Runtime routing:

```text
logical entity address
-> optional active-owner routing
-> kernel database routing
-> owning domain transaction and constraints
-> committed event and projection updates
```

Entity addresses never contain a PostgreSQL shard. Moving a tenant or aggregate between partitions
or shards must not change its public identity or domain contract.

Read replicas may serve explicitly stale-tolerant queries. ADR-0039 also selects a deferred,
route-scoped PostgreSQL 19 `WAIT FOR` path for read-your-writes after its consistency-token,
timeout, timeline, authorization, no-fallback, load, and failover gates pass. Until activation,
required read-after-write behavior remains on the authoritative path. Invariant-sensitive reads and
writes remain on a transactionally appropriate primary or shard. Every currently accepted atomic workflow
must remain transactionally colocated. Changing an accepted invariant from one PostgreSQL
transaction to a durable process, event, or compensation requires a superseding consistency ADR;
operators must not make that semantic change through shard placement. New cross-shard work must stay
explicit, and infrastructure must not pretend several shards form one local transaction.

## Deployment Targets

[ADR-0164](../decisions/0164-deploy-with-docker-and-cloudflare-workers.md) names two targets for one
source revision. Profiles below describe topology and maturity; a target describes the host.

- **Docker:** the `entry + postgresql` Compose profile in
  [`deploy/entry/compose.yaml`](../../deploy/entry/compose.yaml). It carries the late Q1 2027
  readiness target through the production gates.
- **Cloudflare Workers (planned):** the API and web application on Workers, reaching PostgreSQL
  through Hyperdrive, with Cron Triggers draining the job table and outbox through the same
  run-once functions as the worker. Rendering and jobs that do not fit the Worker CPU limit run in
  a container beside it. Alchemy infrastructure as code declares the stack. PostgreSQL owns
  business state. R2 can also hold original internal-document files as described below. Other
  uses of Workers storage are limited to delivery state, caches and rebuildable files.

Tumaata Managed is an operated offering of the Docker target. Tumaata runs the application and
its infrastructure and handles backups, upgrades, and recovery. The search choices for
self-hosted Docker, Workers, and Tumaata Managed are defined in
[Search Architecture](../architecture/search-architecture.md#search-by-deployment-model).

For the Internal Documents module, the self-hosted Docker target uses **SeaweedFS** and the
Cloudflare Workers target uses **R2**. Each deployment writes to its selected store through the
S3-compatible adapter. Self-hosted operators maintain SeaweedFS. Cloudflare maintains the R2
service. On both targets the deployment owner manages access, retention and backups and must
rehearse recovery of the originals together with PostgreSQL before admitting real documents.
The [accepted storage decision](../decisions/0166-evaluate-versioned-storage-for-internal-documents.md)
and [pilot results](../proposals/internal-documents.md#feasibility-tests) distinguish the selected
backends from the integrations that have been verified.

## Deployment Profiles

Deployment topology and financial authority are separate selectors. The runtime accepts:

| Selector | Values | Meaning |
| --- | --- | --- |
| `TUMAATA_DEPLOYMENT_PROFILE` | `entry`, `standard`, `scale`, `enterprise` | operational topology and maturity target |
| `TUMAATA_FINANCIAL_AUTHORITY` | `postgresql`, `tigerbeetle` | authority used by the `FinancialLedgerPort` composition |

The executable reference profile is [`deploy/entry/compose.yaml`](../../deploy/entry/compose.yaml):
`entry + postgresql`, with PostgreSQL 19, migrations, API, and workers. It intentionally supplies no
TigerBeetle settings. Selecting `tigerbeetle` requires the conditional replica, ledger, code, and
currency settings and remains subject to the financial readiness gate; changing an environment
variable is not a cutover or reconciliation.

Current maturity:

- **Entry + PostgreSQL:** executable through both API and worker composition roots; no TigerBeetle
  dependency is required.
- **Standard + PostgreSQL:** composition-compatible, but PostgreSQL HA, pooling, backup, and failover
  evidence are not supplied by this repository.
- **Scale + TigerBeetle:** adapter-compatible, but multi-replica quorum, recovery, reconciliation,
  signing custody, and outage evidence remain unresolved.
- **Enterprise:** topology-agnostic contracts exist, but WorkloadCell routing, hard isolation,
  regional DR, and deployment automation are not implemented.

### Minimal

A small installation may use:

- static frontend hosting;
- one API deployment;
- one PostgreSQL deployment;
- PgQue consumers and job workers colocated with application processes;
- PostgreSQL-backed search and reporting;
- no distributed cache;
- no Stateful Entity Runtime;
- the compatibility job layer instead of `pg_durable`.

Logical boundaries still apply even when processes are colocated.

### Workload-isolated

A deployment seeking query-to-command non-interference separates:

- command, query, and async ingress and execution budgets;
- command primary credentials, query projection credentials, optional bounded read-only query-
  authorization credentials, and narrow async lifecycle credentials;
- command, query-authorization, query-projection, and async connection pools;
- projection-safe dashboard reads from PostgreSQL-primary execution;
- hard physical ceilings from adaptive safe ceilings.

Projection failure returns declared stale, `429`, or `503` behavior and does not open a primary
fallback. Async-triggered business commands use existing job or workflow durability to reach a
command-capable worker composition root, then re-enter command admission and credentials without
loopback HTTP. The deployment publishes the exact protected resources, shared dependencies,
excluded failure modes, and overload-test results.

When PostgreSQL 19 `reserved_connections` implements the command connection reserve, deployment
validation must prove:

- only the command login inherits `pg_use_reserved_connections`;
- query, reporting, and async credentials cannot use reserved or superuser slots;
- total pool maxima, administrative headroom, and server reserves fit `max_connections`;
- saturating ordinary slots rejects query and async connection attempts while a bounded command
  connection still succeeds;
- query and async saturation does not exceed the reviewed command latency and success objectives;
- projection failure or saturation never changes routing to the primary.

### Scaled or WorkloadCell-isolated

A larger installation may independently add or scale:

- CDN, a thin workload router, and multiple API replicas;
- bounded tenant-group WorkloadCells with staggered deployment and evacuation;
- tenant-aware recursive shuffle sharding inside selected workload planes;
- connection pooling and reviewed PostgreSQL replicas or partitioning; shards only after ADR-0067,
  measured need, and reviewed routing, transaction, recovery, and isolation evidence;
- dedicated PgQue consumer and job-worker pools;
- selected stateful entity categories through a distributed adapter;
- distributed caches;
- rebuildable search and analytics stores;
- `pg_durable` after compatibility and production approval;
- separately deployed connectors and observability infrastructure.

Scaling one layer must not require domain contracts to know its topology.

## Operator Freedom and Limits

Deployment operators may optimize each layer independently, provided that authorization, tenant
isolation, idempotency, transactions, database constraints, recovery, audit, and canonical ownership
remain intact.

Self-hosted operators may choose infrastructure appropriate to their workload. In a managed service,
the platform operator owns topology decisions. Plugins and business users cannot bypass
architectural boundaries or select arbitrary infrastructure through domain inputs.

Products such as `workerd`, PgQue, `pg_durable`, Redis, ClickHouse, a pooler, or a search engine are not
granted business authority merely because they are deployed. tumaata depends on the minimum
architectural semantics assigned to each layer and keeps product-specific topology behind
infrastructure adapters or composition roots.

WorkloadCell placement and ResourceLease acquisition likewise do not grant tenant visibility,
capabilities, durability, or canonical ownership.
