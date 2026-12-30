# Documentation Boundaries

> **Status:** Canonical documentation policy
>
> **Owns:** Document purpose, source-of-truth boundaries, duplication rules, and
> cross-document reference conventions.
>
> **Related documents**
>
> - Documentation index: [`./README.md`](./README.md)
> - Agent rules: [`../AGENTS.md`](../AGENTS.md)
> - Documentation workflow: [`./development/documentation-workflow.md`](./development/documentation-workflow.md)
> - ADR index: [`./decisions/README.md`](./decisions/README.md)

## Purpose

Each architectural fact must have one canonical owning document. Other files may
summarize it for navigation or explain why it was chosen, but they must not
create a second independent definition.

## Ownership Matrix

| Document type | Owns | Must not own |
|---|---|---|
| Root `README.md` | Project entry point and active-stack summary | Detailed architecture rules |
| `AGENTS.md` | Executable instructions for coding agents | Product rationale or full specifications |
| `docs/README.md` | Curated documentation navigation | Architecture content |
| `architecture/overview.md` | Short current-system map | Detailed subsystem policy |
| `architecture-spec-v4.md` | System-wide runtime and boundary decisions | Full subsystem detail |
| Subsystem architecture file | Detailed rules for exactly one subsystem | Historical decision rationale |
| Module `RULES.md` (`erp/modules/<module>/`) | Current rules whose invariant one module owns, each named by the test that enforces it | Cross-module or system-wide rules |
| ADR | Context, alternatives, decision, and consequences | Complete current-state specification |
| Reference document | Analysis and conceptual background | Binding implementation rules |
| Development workflow | How documentation and implementation are maintained | Domain architecture |
| Roadmap index and subroadmaps | Sequencing, dependencies, readiness, and exit gates | Detailed architecture rules or historical rationale |
| Target design (`architecture/target/`) | An inactive design retained for a later activation ADR | Current behavior or rules |
| Adoption phase review (`proposals/alchemy-domain/`) | One adoption phase's scope, the aggregates it may move, open questions, and the five-view review the owner accepts before the phase starts | Sequencing and gates, or current rules |

## Canonical Topic Owners

| Topic | Canonical owner |
|---|---|
| Runtime and global module shape | [`./architecture/architecture-spec-v4.md`](./architecture/architecture-spec-v4.md) |
| Stateful entity ownership, routing, lifecycle, and runtime observability | [`./architecture/target/runtime-architecture.md`](./architecture/target/runtime-architecture.md) (target design, ADR-0093) |
| Canonical/runtime state classification and consistency protocol | [`./architecture/state-and-consistency.md`](./architecture/state-and-consistency.md) |
| Financial ledger authority, execution, and reconciliation | [`./architecture/financial-ledger.md`](./architecture/financial-ledger.md) |
| Frontend SPA, SolidJS 2.0, application state ownership, compiler boundary, routing, workspace-mode state integration, and TanStack UI infrastructure | [`./architecture/frontend.md`](./architecture/frontend.md) |
| Skeleton loading UI, Skullet runtime measurement, and the adapter boundary | [`./architecture/skeleton.md`](./architecture/skeleton.md) |
| UI design authority, Product Patterns, shell, where UI values live, and tested UI floors | [`./architecture/design-system.md`](./architecture/design-system.md) |
| Interface languages, locale formatting, and the text catalog | [`./architecture/frontend.md`](./architecture/frontend.md) |
| The names of statuses, types, and other codes in each language | `src/words.ts` of the module that defines the code (ADR-0180) |
| The wording of interface text in each language | One `.po` file per language beside the feature or module that owns it, once Lingui is in place (ADR-0279) |
| PostgreSQL ownership, integrity, logical database, and physical data placement | [`./architecture/postgresql-19-architecture.md`](./architecture/postgresql-19-architecture.md) |
| Workload planes, non-interference, WorkloadCells, shuffle sharding, and resource admission | [`./architecture/target/workload-isolation.md`](./architecture/target/workload-isolation.md) (target design, ADR-0093) |
| Analytic-plane authority, fact and metric contracts, freshness, projection providers, and activation gates | [`./architecture/target/analytics-architecture.md`](./architecture/target/analytics-architecture.md) (target design, ADR-0093) |
| Search authority, projections, providers, and search-specific workload safety | [`./architecture/search-architecture.md`](./architecture/search-architecture.md) |
| Authorization | [`./architecture/authorization.md`](./architecture/authorization.md) |
| External identity, authentication, principals, sessions, and revocation | [`./architecture/identity-and-principals.md`](./architecture/identity-and-principals.md) |
| HTTP authentication, tenant context, transport authorization, and API security boundary | [`./architecture/api.md`](./architecture/api.md) |
| Procurement ownership, Supplier Accounts, Purchase Orders, and receipt activation gates | [`erp/modules/procurement/RULES.md`](../erp/modules/procurement/RULES.md) |
| Products, their categories, and what changing or stopping one means | [`erp/modules/product/RULES.md`](../erp/modules/product/RULES.md) |
| Sales customers, quotations, Sales Orders, and order lifecycle | [`erp/modules/sales/RULES.md`](../erp/modules/sales/RULES.md) |
| Events and messaging | [`./architecture/pgque-messaging.md`](./architecture/pgque-messaging.md) |
| External integration surface and connector protocols | [`./architecture/integration-architecture.md`](./architecture/integration-architecture.md) |
| Document snapshots, Document AST, renderer capabilities, template/artifact versioning, and rendering workload security | [`./architecture/document-rendering.md`](./architecture/document-rendering.md) |
| Jobs and durable workflow engine selection | [`./architecture/durable-execution.md`](./architecture/durable-execution.md) |
| Process Studio canvas-centric workspace behavior, catalogs, Process IR, definition governance, and static validation | [`./architecture/process-studio.md`](./architecture/process-studio.md) |
| Plugin trust and extension model | [`./architecture/plugin-architecture.md`](./architecture/plugin-architecture.md) |
| Hierarchy and graph selection | [`./architecture/hierarchy-and-graph-selection.md`](./architecture/hierarchy-and-graph-selection.md) |
| Architecture enforcement | [`./architecture/architecture-enforcement.md`](./architecture/architecture-enforcement.md) |
| Testing strategy | [`./development/testing.md`](./development/testing.md) |
| Database roles and privileges | [`./operations/database-roles.md`](./operations/database-roles.md) |
| Roadmap sequencing and release gates | [`./roadmap/README.md`](./roadmap/README.md) |
| Alchemy Domain adoption sequencing, gates, and aggregate authority | [`./roadmap/alchemy-domain.md`](./roadmap/alchemy-domain.md) (ADR-0124) |

## Duplication Rules

Allowed duplication:

- a one-line stack summary in the root README;
- a short architecture summary in `overview.md`;
- the selected option inside an ADR;
- a cross-reference note.

Forbidden duplication:

- two files independently defining the same invariant;
- repeated SQL schemas that can diverge;
- multiple competing module-boundary rules;
- copying a subsystem specification into `AGENTS.md`;
- treating a reference document as an active decision without an ADR.

## Cross-Reference Convention

When one document depends on another, add a note near the top:

```md
> **Related documents**
>
> - Frontend architecture: [`./architecture/frontend.md`](./architecture/frontend.md)
```

Use a relative path from the current file. The visible link text should include
the path or an unambiguous document title.

## Updating a Decision

When a decision changes:

1. create a new ADR;
2. mark the earlier ADR as superseded;
3. update the canonical subsystem document;
4. update only summaries that mention the old selection;
5. do not copy the new detailed rule into every referring document.
