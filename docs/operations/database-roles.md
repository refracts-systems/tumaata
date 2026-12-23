# Database Roles and Privileges

> **Status:** Canonical
>
> **Owns:** PostgreSQL runtime roles, privilege boundaries, grant strategy, and
> role-level enforcement of schema ownership.
>
> **Related documents**
>
> - PostgreSQL architecture: [`../architecture/postgresql-19-architecture.md`](../architecture/postgresql-19-architecture.md)
> - Logical database and physical placement:
>   [`../decisions/0067-separate-logical-database-and-physical-data-placement.md`](../decisions/0067-separate-logical-database-and-physical-data-placement.md)
> - Architecture enforcement: [`../architecture/architecture-enforcement.md`](../architecture/architecture-enforcement.md)
> - Authorization architecture: [`../architecture/authorization.md`](../architecture/authorization.md)
> - Identity and principals: [`../architecture/identity-and-principals.md`](../architecture/identity-and-principals.md)
> - HTTP API boundary: [`../architecture/api.md`](../architecture/api.md)
> - Testing strategy: [`../development/testing.md`](../development/testing.md)

## Purpose

Application-level module boundaries must be reinforced by PostgreSQL privileges.
No normal runtime process should connect as a superuser or schema owner.

## Role Classes

Recommended login and group roles:

```text
tumaata_migrator
tumaata_api
tumaata_worker
tumaata_event_relay
tumaata_reporting
tumaata_observer
tumaata_break_glass
```

A hard-isolated deployment additionally uses distinct login identities such as:

```text
tumaata_command
tumaata_projection_query
tumaata_query_authorizer
tumaata_async_worker
```

These names describe deployment responsibility, not business capability ownership. A minimal
colocated profile may retain `tumaata_api` and `tumaata_worker`, but it cannot claim the same physical
resource separation.

Additional non-login ownership roles may exist per schema:

```text
tumaata_owner_identity
tumaata_owner_auth
tumaata_owner_sales
tumaata_owner_inventory
tumaata_owner_accounting
tumaata_owner_billing
tumaata_owner_workflow
tumaata_owner_integration
```

An audit owner role is added only when a concrete audit schema and package are accepted and registered
in `db/ownership.toml`; audit evidence does not receive speculative schema ownership.

## Hard-Isolation Role Boundaries

`tumaata_command` connects to the PostgreSQL primary through the command pool and may execute the
approved domain transactions required by public commands. It is used by command-capable API and
worker composition roots and receives the command resource reserve.

`tumaata_projection_query` connects only to the approved projection store or isolated read path. It
must not:

- possess a PostgreSQL-primary credential;
- inherit `tumaata_api` or schema-owner privileges;
- open command transactions;
- use a configuration fallback to the command pool or primary.

`tumaata_query_authorizer` is optional when sensitive projection reads require current
owner-controlled authorization. It uses a separate, bounded, read-only primary pool and may invoke
only approved owner-controlled authorization-check contracts or functions, including the current
scope, relationship, and SoD checks those owners require. The selected RelationshipEngine is reached
only through the tumaata Authorization abstraction and its own bounded provider budget; this database
role never exposes provider types or turns a provider result into business authority. If the required
owner state or relationship consistency is unavailable through that bounded path, the route is
authoritative only when it was declared that way in its contract; it is not an outage fallback for a
selected-engine-dependent sensitive decision. Otherwise the role fails the query path closed. It must
not use the command pool, mutate grants, or read arbitrary domain payloads.
Saturation fails the query path closed.

`tumaata_async_worker` uses an async-specific pool and only the privileges required by registered
PgQue consumers, job lifecycle, projection builders, workflow orchestration, and integration
delivery. It must not receive broad mutation rights to core domain schemas. When async orchestration
initiates a canonical business command, it uses the existing job or workflow durability semantics to
hand work to a command-capable worker using the `tumaata_command` path. Domain services are invoked
locally rather than through loopback HTTP. Its maximum connections must not consume the command
reserve.

Separate login roles on one PostgreSQL instance provide privilege and connection isolation, not
complete CPU, I/O, WAL, lock, or storage isolation. Deployment claims must name the resources that
are physically independent.

### PostgreSQL Connection-Admission Reserve

A PostgreSQL 19 deployment may use `reserved_connections` as the server-level mechanism for the
reviewed command connection reserve. Grant the predefined `pg_use_reserved_connections` role only
to `tumaata_command`; query, reporting, and async lifecycle roles must not inherit it.

```sql
GRANT pg_use_reserved_connections TO tumaata_command;
```

Budget available ordinary slots as:

```text
ordinary_slots =
  max_connections
  - reserved_connections
  - superuser_reserved_connections
```

Pool maxima, administrative headroom, and other runtime connections must fit the reviewed budget.
The command role may use ordinary slots during normal operation; the server reserve controls which
roles may establish a new connection after ordinary slots are exhausted. It is therefore a
connection-admission reserve, not a dedicated command pool or a CPU, memory, I/O, WAL, lock, or
storage guarantee. `superuser_reserved_connections` remains an emergency administrative reserve and
must not be consumed by application roles.

A workload-isolated deployment must prove that ordinary slots can be saturated while a command role
can still establish a bounded connection, and that query and async roles cannot use the server
reserve. Application admission and pool ceilings remain required because the database reserve does
not bound work after a connection is acquired.

Secrets for these roles must be delivered only to their intended composition roots. Query images,
containers, or processes must not receive the command secret even when the application packages are
shared. A logical database endpoint is not a wildcard credential: each composition root receives
only the placement credentials required by its approved workload and authority.

## Migrator Role

`tumaata_migrator` may:

- execute reviewed migrations;
- create or alter approved schemas;
- create tables, constraints, indexes, functions, views, policies, and grants;
- assume controlled schema-owner roles during deployment.

It must not be used by API, worker, relay, or reporting processes.

## API Role

`tumaata_api` may:

- connect to the application database;
- use approved schemas and public functions;
- read and write domain data required by synchronous requests;
- set validated tenant and principal context;
- execute approved transaction-aware operations.

It must not:

- execute DDL;
- bypass RLS;
- assume schema-owner roles;
- use superuser privileges;
- access operational secrets stored outside its responsibility.

## Worker Role

`tumaata_worker` may:

- execute approved background jobs;
- access domain operations required by those jobs;
- consume relevant PgQue streams;
- update job lifecycle state;
- start or resume approved durable workflows.

Its privileges should be narrower than the union of all application schemas.
Grant only what registered worker capabilities require.

Provisioning creates the `pgque_reader`, `pgque_writer`, and `pgque_admin` roles before migrations run
(ADR-0182); otherwise the first migration creates them and needs `CREATEROLE`. Roles that append
events need only the right to send; the API also reads `pgque.tick` for its startup check. The worker
consumes, ticks, and rotates. `pgque_reader` sees every queue of every tenant, so grant it to no
other role; entries carry identifiers only.

## Event Relay Role

`tumaata_event_relay` may:

- read approved PgQue streams;
- access integration outbox state;
- update delivery attempts and cursors;
- write integration-delivery audit information.

It should not have broad mutation access to core accounting, inventory, sales,
or authorization tables.

## Reporting Role

`tumaata_reporting` is read-only and may access:

- approved reporting views;
- safe projections;
- explicitly granted reference data.

It must not read raw sensitive columns unless the reporting requirement and data
classification explicitly allow it.

## Observer Role

`tumaata_observer` may read operational metadata required for monitoring, such
as approved statistics, health views, and migration state.

It must not read business payloads by default.

## Break-Glass Role

`tumaata_break_glass` is reserved for exceptional administration.

Requirements:

- no routine application use;
- strong authentication;
- time-bounded access;
- explicit approval;
- complete audit logging;
- post-use review;
- credential rotation or revocation after use.

## Domain Object Store Role

> **Status:** Proposed in Alchemy Domain phase 0 (ADR-0124). No `tumaata_domain_host` role exists
> yet and no production path uses the host; this section describes the role the phase proposes.

The Effect Cluster host of the domain model port (ADR-0124) keeps aggregate state in
`domain_model.alchemy_domain_objects`, created by migration and owned by the migrator. It is to
connect as its own login, `tumaata_domain_host`, through `CLUSTER_DATABASE_URL`; the host names its table
without a schema, so `ALTER ROLE tumaata_domain_host SET search_path = domain_model`.

`tumaata_domain_host` receives `USAGE` and `CREATE` on the `domain_model` schema and
`SELECT`, `INSERT`, `UPDATE`, and `DELETE` on the table, and nothing else. `CREATE` is
required: the host runs `CREATE TABLE IF NOT EXISTS` at startup, and PostgreSQL checks the schema
privilege before it checks whether the table exists. The schema holds only host tables so that this
`CREATE` reaches nothing else. A trigger on the table, which the host role does not own, refuses
`UPDATE`, `DELETE`, and `TRUNCATE` of recorded events (`event:` keys). Only the API composition
roots that host the model read or write this table; `tumaata_reporting` has no grant.

## Ownership Model

Objects should be owned by non-login owner roles, not by runtime login roles.

Example:

```sql
CREATE ROLE tumaata_owner_inventory NOLOGIN;
CREATE ROLE tumaata_api LOGIN;
CREATE ROLE tumaata_worker LOGIN;
```

The migrator may assume an owner role under controlled deployment procedures.
Runtime roles receive only required grants.

## Default Privileges

Set default privileges so newly created objects do not accidentally become
publicly accessible.

Review at least:

```sql
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON DATABASE tumaata FROM PUBLIC;
```

Grant `USAGE`, `SELECT`, `INSERT`, `UPDATE`, `DELETE`, and function execution
explicitly according to responsibility.

## Schema Ownership Enforcement

The role model should reflect the same ownership registry used by architecture
tooling.

```text
schema owner
-> owns DDL objects

runtime role
-> receives narrow DML or function privileges

non-owner domain
-> reaches behavior through an approved contract
```

Direct cross-domain table access should be denied where practical. When a shared
transaction requires cross-domain behavior, expose an approved database
function or application service rather than granting arbitrary table access.

## RLS Context

Application roles must set tenant and principal context through a validated,
transaction-local mechanism.

Requirements:

- context cannot leak across pooled connections;
- every transaction resets or sets context explicitly;
- missing context fails closed;
- privileged maintenance paths are separate and audited.

## Search Path

Use an explicit, restricted `search_path`. Security-sensitive functions should
set a safe search path and use schema-qualified references.

Do not depend on mutable global search-path assumptions.

## Secrets

Database credentials must be:

- unique per runtime role;
- stored in a secret manager or equivalent protected mechanism;
- rotated independently;
- absent from source control and logs;
- scoped to the intended environment.

## Testing

Privilege tests must prove that:

- runtime roles cannot execute DDL;
- reporting cannot mutate state;
- relay cannot mutate core domain tables;
- tenant context is required;
- RLS isolates tenants;
- unauthorized cross-schema writes fail;
- owner and break-glass privileges are not available to normal processes;
- projection-query credentials cannot connect to or inherit privileges on the primary;
- query-authorizer credentials are read-only, narrowly granted, separately pooled, and fail closed;
- async lifecycle credentials cannot mutate core domain facts outside the command path;
- async and query pool maxima cannot consume the reviewed command connection reserve;
- only the command login inherits `pg_use_reserved_connections`;
- ordinary-slot saturation still permits a bounded command connection while query and async
  connection attempts fail;
- `superuser_reserved_connections` remains unavailable to all application roles;
- pooled tenant and principal context cannot leak across workload roles;
- relationship-evaluator outage, timeout, stale revocation, and unknown results fail closed for
  sensitive queries.

## Operational Review

Review role grants:

- before production launch;
- after adding a module;
- after adding a plugin capability;
- after a security incident;
- during periodic access reviews.

## Completion Criteria

The role model is complete when:

- every process has a dedicated role;
- isolated command, projection-query, and async composition roots receive only their own secrets;
- no normal process uses superuser or schema-owner credentials;
- grants match the schema ownership registry;
- privilege tests run in CI or deployment validation;
- break-glass access is controlled and audited.
