# Plugin Architecture

> **Status:** Canonical design concern
>
> **Framework reset ([ADR-0091](../decisions/0091-adopt-framework-and-flagship-erp.md)):** ADR-0007
> and ADR-0023 are superseded. The active rule is ADR-0091 §3: modules, including `extensions/` and
> localizations, extend each other only through public contracts, events, and released, versioned
> extension points, delivered through the module manifest and registry in
> [`../proposals/framework-reset.md`](../proposals/framework-reset.md#6-framework-capabilities-in-the-order-the-erp-pulls-them).
> The contribution model below (extension by contribution, contributor contracts as released
> extension points) carries over unchanged. Trust levels, sandboxed plugins, declarative tenant
> extensions, and the plugin manifest fields are retained as target design, not current scope: an
> extension point is added only when a flagship module needs it, and release governance comes after
> there are extension developers.
>
> **Related documents**
>
> - Active architecture: [`./architecture-spec-v4.md`](./architecture-spec-v4.md)
> - Authorization: [`./authorization.md`](./authorization.md)
> - Process Studio: [`./process-studio.md`](./process-studio.md)
> - External integration surface: [`./integration-architecture.md`](./integration-architecture.md)
> - Frontend architecture: [`./frontend.md`](./frontend.md)
> - Design system: [`./design-system.md`](./design-system.md)
> - Primitive and domain roadmap: [`../roadmap/README.md`](../roadmap/README.md)
> - Framework and flagship ERP (current extension rule):
>   [`../decisions/0091-adopt-framework-and-flagship-erp.md`](../decisions/0091-adopt-framework-and-flagship-erp.md)
> - Plugin ADR (superseded by ADR-0091):
>   [`../decisions/0007-adopt-tiered-plugin-trust.md`](../decisions/archive/0007-adopt-tiered-plugin-trust.md)
> - Capability-oriented contribution ADR (superseded by ADR-0091):
>   [`../decisions/0023-adopt-capability-oriented-plugin-contribution.md`](../decisions/archive/0023-adopt-capability-oriented-plugin-contribution.md)
> - Localization ADR:
>   [`../decisions/0016-isolate-jurisdiction-localization.md`](../decisions/0016-isolate-jurisdiction-localization.md)

## Position

Extension boundaries must be designed before version 1, but a full marketplace and arbitrary
third-party runtime are post-version-1 concerns.

## Contribution Model

tumaata uses **extension by contribution**, not in-place extension of a core
model, table, repository, or domain implementation.

- **Public contracts** serve ordinary domain consumers through supported
  commands, queries, services, DTOs, errors, and events.
- **Contributor contracts** are separate, versioned extension points published
  deliberately by a core domain or platform capability.
- A contributor contract does not transfer ownership of the core invariant.
- Physical importability does not make an internal implementation an accessible
  dependency; only published public or contributor contracts are supported.

A plugin therefore participates in a domain through an explicit capability
surface rather than becoming another implementation of the domain's model.
The original rationale is in
[`../decisions/0023-adopt-capability-oriented-plugin-contribution.md`](../decisions/archive/0023-adopt-capability-oriented-plugin-contribution.md),
superseded by ADR-0091, whose §3 keeps this model as the clean-core rule.

Generated structural ergonomics is tooling, not a second ownership system. It may scaffold schemas,
DTOs, ordinary queries, form metadata, CRUD helpers, API documentation inputs, and test skeletons
from owner-reviewed metadata. It must not generate or claim protected transitions, authorization,
transaction boundaries, cross-domain consequences, fact authority, or persistence ownership.
Generated artifacts remain subject to the same public-contract, package-boundary, capability, and
compatibility checks as handwritten code.

## Extension Classes

### Core Module

Compiled and released with tumaata. It may participate in core transactions and owns a domain
schema.

### Trusted Server Plugin

Installed by an operator, compiled into the deployment, and trusted as server code. It owns its own
schema and may register migrations, event consumers, workflows, routes, and UI contributions within
declared capabilities.

### Sandboxed Plugin

Runs without direct database or native access. It uses host capabilities with strict CPU, memory,
time, network, and I/O limits. This is a later-phase feature.

### Declarative Tenant Extension

Uses metadata or a typed DSL for:

- custom fields;
- layouts;
- approval policies;
- reports;
- notifications;
- webhooks;
- safe automations.

It cannot execute arbitrary code or modify core invariants.

Custom fields ([ADR-0109](../decisions/0109-release-custom-fields-as-an-extension-point.md),
[ADR-0176](../decisions/0176-let-custom-fields-reference-released-documents.md)) have six closed
kinds: text, number, date, boolean, choice, and reference.

- A choice option has a code, a label, and a retired flag. The stored value is the code, and options
  are retired, never deleted. `GET …/custom-fields/usage` counts, for whoever configures the fields, how
  many documents have a value in each field and in each option.
- `GET …/custom-fields/schema` describes what a write may send as a JSON Schema document, for agents and
  generated forms. It checks the shape; whether a document exists is known only at the write.
- A reference names one document type whose owner declares the `reference` extension point and
  provides resolve, search, and a read capability. The framework calls targets through a registry
  built at the composition root, so a referencing module never imports a target. A write must name
  an active document in the referencing document's scope. A reference may hold up to 20 ids.
- A label is shown only to a caller with the target's read capability, and an issued document
  freezes the labels it renders.
- An owner may filter its lists by every kind but text
  ([ADR-0288](../decisions/0288-filter-every-list-from-fields-its-owner-declares.md)). The custom-fields
  service returns the ids to keep and the ids to leave out, at most 1,000 each; owners never join the
  custom-fields schema, and no custom field enters a search projection. The bill list takes every
  operator of a kind; the customer and product lists still take exact values only.
- An owner adds the routes with `customFieldEndpoints`. A grant for one legal entity reads and writes the
  values of its documents.

A list declares the fields that filter it as `ListFields` in `framework/modules/list-filters`, which checks
the conditions, turns them into SQL, and describes the fields for a screen and an agent. The owner declares
the views of its lists in `src/list-views.ts`: the built-in ones, the columns, and the capability that changes
those of the company. `framework/modules/list-views` serves them for every list under `/list-views/{list}`, so a
new list adds no route ([ADR-0299](../decisions/0299-list-parties-ledgers-and-stock-like-documents.md)).

## Trust Levels

```text
CORE
TRUSTED_SERVER
SANDBOXED
DECLARATIVE
```

Trust level controls database access, network access, native FFI, migration rights, and eligibility
to declare capabilities or register contributions. It does not grant a tumaata business capability;
a tenant administrator cannot elevate trust.

Trust levels classify extension trust, while catalog provenance (`Domain | Plugin | External` and
`DomainAction`/`PluginAction`/`ExternalAction` or event counterparts) classifies contract origin.
These are separate dimensions: neither label implies the other or authorizes execution.

## Ownership

A plugin may only write to its owned schema unless a core module exposes an explicit contributor
contract. Direct mutation of core accounting or inventory tables is forbidden.

A plugin manifest declares its identity, versions, trust level, execution/deployment topology,
dependencies, entry point, owned schemas, requested capabilities, and declared contributions. The
plugin's eligible capability surface is bounded by the intersection of declared capabilities, trust
policy, installation policy, and tenant policy. A declaration is a request, not a grant, and this
intersection is not a runtime authorization decision: each operation MUST pass the existing tumaata
AuthZ Kernel and the owning domain's current authorization and business-policy checks. Process
invocations MUST also satisfy
the applicable catalog release, version, scope, and execution-context requirements.

Trust level and deployment topology are separate dimensions. Local execution is not automatically
trusted, and remote execution is not automatically untrusted.

Core modules and trusted server plugins may contribute versioned Typed Action
Catalog and Typed Event Catalog entries through approved contributor contracts.
A connector is an integration-adapter role, not a plugin trust level or separate
extension-authority model. Trusted plugins may supply connector adapters, but
protocols, credentials, retries, and external failures remain behind the
integration boundary and cannot become domain invariants.

A plugin contribution is Process Studio-ready only after it satisfies the
primitive and Level 3 domain-provider gates in
[`../roadmap/domain-maturity.md`](../roadmap/domain-maturity.md), and its catalog
entries meet Process Studio's release and compatibility requirements. Plugin
trust or installation MUST NOT bypass those gates. A manifest's `workflow`
declaration refers to plugin-local implementation or domain-local coordination;
it is not a Process Studio definition or Process IR contribution. Process Studio
owns cross-domain definitions, Process IR, release/deployment, and runtime
orchestration, and may invoke plugin behavior only through released compatible
catalog contracts.

Plugin UI contributions MUST target an explicitly host-published semantic
extension point and use its versioned contract. Examples such as an object-related
section, contextual inspector, integration summary, or settings section are
illustrative categories, not published extension-point identifiers. UI and route
contributions MUST render within the host-owned shell and use public design-system
contracts. They MUST NOT replace the shell or workspace frame, redefine global
navigation, inject arbitrary DOM or scripts, add global CSS, override design
system tokens, or depend on private UI internals. Declarative layout metadata may
configure only host-published extension points; without one, the corresponding
UI contribution is unsupported. Shell presentation is owned by
[`design-system.md`](./design-system.md), and route composition by
[`frontend.md`](./frontend.md).

Declarative tenant extensions may compose and configure approved entries but
cannot register arbitrary executable code, forge catalog metadata, or elevate
their trust. Detailed process contribution rules are owned by
[`process-studio.md`](./process-studio.md).

## Lifecycle

A plugin manifest must define:

- stable identifier;
- semantic version;
- plugin API version;
- trust level;
- compatible tumaata range;
- dependencies;
- entry point;
- owned schema;
- declared capabilities;
- execution/deployment topology;
- declared action, event, workflow, route, connector, and UI contributions.

Of these, `release` in the module manifest exists today: the version of an extension that is not released with tumaata, and the
range of tumaata versions it fits. The migrator refuses any other combination
([ADR-0307](../decisions/0307-publish-one-version-in-channels-with-its-build.md)).

Each host-facing contribution MUST reference its owner-published contract and compatible version:
action/event entries use their catalog identities and versions, connector adapters use integration-
owned versioning, and UI entries identify the host-published extension point and contract version.
The plugin API version covers manifest/host API compatibility; it MUST NOT replace owner-specific
compatibility or create a redundant generic contribution-version axis.

Installation does not make a contribution Process Studio-ready. It must pass the relevant public
contract, schema, capability, compatibility, idempotency, recovery, observability, and maturity
gates before production orchestration may use it.

The plugin loader, manifest registry, sandbox runtime, and marketplace are not part of the current
implementation; they remain design and roadmap work.

## Localization Boundaries

Shared primitive cores remain jurisdiction-neutral. Jurisdiction-specific policy, identifiers,
codes, evidence formats, reporting formats, and authority integrations belong to explicit
localization boundaries.

A localization may be a core module released with tumaata or a trusted server plugin installed by
an operator. In the repository each localization is an extension named `extensions/localization_<country>`
([ADR-0172](../decisions/0172-keep-localizations-in-extensions.md)); `localization_id` is released with
tumaata. Both use public domain contracts or explicit contributor contracts and must not mutate
another module's tables, redefine its invariants, or patch jurisdiction-specific behavior into
shared primitives.

A localization contract declares its jurisdiction and version. External authority protocols and
formats additionally use versioned integration adapters. Detailed rationale is owned by
[ADR-0016](../decisions/0016-isolate-jurisdiction-localization.md).

## Native Code

Plugins must not load arbitrary native libraries.
