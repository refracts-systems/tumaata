# Proposal: An Operational Ontology over Owner Contracts

> **Draft, not accepted.** Nothing here is a current rule. Only the list of object types is built: each module declares
> its own ([ADR-0313](../decisions/0313-give-every-kind-of-thing-one-name-that-its-owner-declares.md)). Each step below
> needs its own ADR before work starts, and step 4 needs a named customer with a legacy ERP.
>
> **Related:** [`../architecture/architecture-spec-v4.md`](../architecture/architecture-spec-v4.md) ·
> [`../architecture/authorization.md`](../architecture/authorization.md) ·
> [`../architecture/process-studio.md`](../architecture/process-studio.md) ·
> [`../architecture/integration-architecture.md`](../architecture/integration-architecture.md) ·
> [`../architecture/search-architecture.md`](../architecture/search-architecture.md) ·
> [ADR-0063](../decisions/0063-define-governed-ai-recommendation-and-agent-boundary.md) ·
> [ADR-0094](../decisions/0094-adopt-module-manifest-registry-and-generator.md) ·
> [ADR-0124](../decisions/0124-adopt-alchemy-domain-in-phases.md) ·
> [ADR-0176](../decisions/0176-let-custom-fields-reference-released-documents.md) ·
> [Palantir reference](../architecture/reference/analytical-isolation-and-semantic-projection-patterns.md)

## Context

A brief asked for a platform in the style of the Palantir Foundry Ontology:

1. One shared operational layer of object types, link types, action types, functions, and
   governance on every object and action.
2. Data pulled from many systems, including a legacy ERP, with write-back, so that ERP functions
   such as purchasing, billing, and job costing can move to the platform and the old ERP can shrink
   or be switched off.
3. People and AI agents working on the same model, with every decision recorded and acting on
   operational state directly.
4. A company's own processes treated as a feature, never forced into a standard template.
5. An operational digital twin for applications, automation, and agents, with strong governance.

tumaata already has most of the parts. They are spread across modules and not presented as one
model:

| Brief                      | tumaata today                                                                                                                                                   |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Object types               | Documents owned by modules and released through `mod.ts` and manifests (ADR-0094)                                                                               |
| Link types                 | The document chain (order, delivery, invoice), custom-field references (ADR-0176), and object relationships in the authorization model                          |
| Action types               | `DomainActionCatalogEntry` in each module's catalog: input, output, and error schemas, capability, scope, idempotency, preconditions, effects, and compensation |
| Functions                  | Pure decision tables planned in Process Studio 0.95                                                                                                             |
| Governance                 | Capabilities, scopes, relationships, typed policies, SoD, delegation, and resolvers (ADR-0170, ADR-0174)                                                        |
| Pull and write-back        | `framework/modules/integrations`: CloudEvents, connectors, idempotent delivery, outbox                                                                          |
| Company-specific processes | Closed declarative extensions: custom fields, references, print layouts, approval policies, Process Studio                                                      |
| People and AI              | ADR-0063: AI may interpret, summarize, and propose; only authorized owner commands change facts                                                                 |

The process module's catalog registry already gathers released actions and events from every
module. What is missing is a catalog of links, one way to describe and invoke any
released action, one audit record per invocation, a read model of objects across modules, and a
rule for objects whose facts still live in another system.

## Principle: the ontology describes and routes; owners keep the facts

The brief's main risk is a second source of truth: an ontology layer that stores objects next to
the tables that own them. Two copies of a fact always drift. tumaata's rule is that one fact has
one owner, in a table or, after a cutover, in a stream, never both (ADR-0124).

So the ontology here owns meaning, access, and routing, and owns no business fact:

- **Owners stay the semantic authority.** An object type, its properties, and its actions are
  whatever the owning module releases. The ontology is derived from manifests and catalogs. It is
  not the global Business Semantic Layer that ADR-0063 declined to introduce.
- **Every change goes through the owner's command.** The ontology never writes a module's tables.
- **Each object type names exactly one authority:** a tumaata module, or an external system during
  a migration.

```text
   People (web)       AI adapter (drafts only)      Process Studio (released processes)
        \                     |                               /
         +------------ Action gateway (describe, invoke) ----+
         |  decode input · current authorization · SoD ·      |
         |  idempotency · approval · action_run · events      |
         +----------------------------------------------------+
                  |                              |
        Ontology catalog                 Object read model
   (from manifests and catalogs)     (projection of owner events,
                  |                    candidates only, dataAsOf)
                  v                              ^
   Owner modules: own tables, invariants,        | outbox
   commands, PostgreSQL transactions ------------+
                  |
   integrations: connectors to an external system
   (idempotent, retried, reconciled, compensated)
```

## Proposed steps

### Step 1: An ontology catalog built from manifests

Each module manifest may declare **object types** next to its actions and events. An object type
names:

- its `api_name`, for example `procurement.purchase_order`, and its owner module;
- its title property and its scope keys (tenant, legal entity, branch, warehouse);
- its properties, by reference to the owner's released output schema, plus any custom fields
  (ADR-0109);
- its **links**: chain links the owner releases (a purchase order to its receipts), custom-field
  references (ADR-0176), and relationships the authorization model already knows;
- its **actions**, by reference to existing `DomainActionCatalogEntry` ids and versions;
- its **authority**: `native` for a tumaata module, or `external` with the system's name.

No new registry is added. The process module's catalog registry
(`erp/modules/process/src/catalog-registry.ts`) already collects every released action and event;
it gains object-type and link entries, checked the same way. One endpoint describes the catalog as
JSON Schema for people, Process Studio, and AI adapters. The architecture tests fail when a manifest
names an action, event, or schema the module does not release.

### Step 2: One action gateway and one `action_run` record

A single gateway invokes any released action by id and version. It adds nothing an owner command
lacks. It makes every invocation look the same.

The gateway lives in the process module, which already resolves released actions and calls owner
commands for Order-to-Cash. It cannot live in `framework/`, because the framework never imports
`erp`. `action_run` lives in the process module's schema, recorded in `db/ownership.toml`.

The gateway:

- decodes the input with the action's schema and rejects unknown versions.
- calls the owner's public command, which checks current authorization, scope, relationship,
  policy, and SoD as it does today. The gateway never checks on the owner's behalf.
- requires an idempotency key when the catalog entry's idempotency is `required`;
- writes one `action_run` row per invocation:

```text
action_run (id uuidv7, tenant_id, action_id, action_version,
            initiator principal, execution principal, on_behalf_of,
            recommendation_ref?, approval_ref?, idempotency_key,
            input_digest, outcome ok|rejected|failed|unknown,
            error_tag?, event_ids[], correlation_id, causation_id, created_at)
```

`action_run` records who asked, who executed, on whose behalf, which recommendation and approval
it binds, and which events followed. It stores a digest of the input, not the input, so it never
holds data the owner would hide. Unknown outcomes use the owner's status or reconciliation
contract.

The web app and Process Studio move to the gateway one action at a time. Owner HTTP routes stay.

### Step 3: An object read model, as candidates

No second projection is added. [`search-architecture.md`](../architecture/search-architecture.md)
already defines a tenant-scoped, cross-domain search projection fed by committed owner events. It
records the source domain, entity type, identifier, contract version, and source version. That
projection serves as the object read model. The new part is link rows beside it:

```text
search link (tenant_id, link_type, from_ref, to_ref, source_event_id, data_as_of)
```

It serves "show me this job with its equipment, purchases, receipts, and invoices" in one read.
Its rows are candidates. They are never proof of current state or of authorization, as
[`search-architecture.md`](../architecture/search-architecture.md) already requires. Every read
filters by the caller's scope, and every action re-reads from the owner. It runs on PostgreSQL, under the
search architecture's rules for revocation, deletion, and staleness, and does not depend on the inactive analytic plane (ADR-0093).

### Step 4: External authority, one object type at a time

An object type whose facts live in a legacy ERP is declared `external`. Moving it into tumaata
follows four phases, and the object has exactly one authority in each:

| Phase               | Authority        | What happens                                                                                                                                                                                |
| ------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| See                 | External         | A connector imports the objects into the read model. People and processes work in tumaata, read-only.                                                                                       |
| Act through tumaata | External         | A tumaata action validates and authorizes, then writes back to the legacy ERP through a connector, with idempotency, retry, evidence, and compensation. The legacy ERP still owns the fact. |
| Cut over            | Moving to native | At a recorded cutover time: freeze, reconcile, and hand the fact to the owner module. The connector now sends the legacy ERP only what it still needs, such as journals.                    |
| Retire              | Native           | The legacy ERP becomes a read-only archive.                                                                                                                                                 |

Start with the functions that change most with a company's own way of working: approvals, job
costing, and milestone billing. Keep the ledger last. This step waits for a named customer with a
legacy ERP: PostgreSQL and the current modules cover a new tenant.

### People and AI on the same model

ADR-0063 sets the rules, and this proposal keeps them:

- An AI adapter reads the catalog and the read model within an explicitly scoped service identity.
  It may draft a typed action: the action id and version, validated input, evidence, and
  uncertainty.
- A person or a released policy reviews the draft. Execution re-enters the owner's command under a
  human execution principal, and `action_run` binds the recommendation, the approval, and the
  execution.
- The model is never a principal, an approver, or an SoD exception, and it never invokes an action.
- Letting a bounded set of actions run without review needs its own ADR, with the evidence ADR-0063
  lists: an allowlist, risk ownership, current authorization and SoD, idempotency and
  reconciliation proof, compensation, and failure-injection tests.

### A company's own processes

Company-specific work is supported through closed kinds that compose, not through tenant code:

| Need                                    | Tool                                                          |
| --------------------------------------- | ------------------------------------------------------------- |
| Extra facts and links between documents | Custom fields and references (ADR-0109, ADR-0176)             |
| Decision rules: who, when, how much     | Process Studio decision tables, approval resolvers (ADR-0174) |
| A company's own flow                    | Process Studio: typed, validated, simulated, versioned        |
| A company's own documents               | Print layouts (ADR-0173, ADR-0175)                            |
| Something truly new                     | A reviewed module or extension that releases contracts        |

## Example: a machine breaks down on a project site

1. A technician records the breakdown. The event links `Equipment EX-204` to `Job JOB-88` in the
   read model.
2. An AI adapter reads the job, its SLA, stock of the part (zero at warehouse B), and the usual
   supplier. It drafts `procurement.requisition.create` with its evidence.
3. The requester reviews and submits the draft. A decision table routes approval: the project
   manager, then finance above Rp 50 million. The `direct_manager` resolver names the person.
4. The project manager approves under "Perlu tindakan". The owner command checks capability,
   scope, and SoD, and `action_run` records the draft, the approval, and the execution.
5. `procurement.purchase_order.issue` runs. If Procurement is native, the order and its outbox row
   commit in one transaction. If the object is still external, the connector writes it to the
   legacy ERP idempotently, and the order shows "waiting for ERP confirmation" until it answers.
6. Goods receipt posts an event, and the job's cost updates in the read model. Milestone billing
   uses the layout its rule selects.
7. From the invoice, the chain leads back through receipt, order, approval, and draft to the
   breakdown, with an actor and a reason at each step.

## What this proposal accepts and rejects from the brief

| Idea from the brief                                      | Verdict                         | Why                                                                              |
| -------------------------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------- |
| Object, link, and action types as one model              | Accept                          | Already present per module; step 1 presents them together                        |
| Security and governance on every object and action       | Accept                          | Capabilities, scopes, relationships, policies, and SoD stay at the owner         |
| Functions callable by people and AI                      | Accept, as pure decision tables | Deterministic, versioned, simulated; no tenant code                              |
| Pull from many systems, write back                       | Accept                          | Through integrations, with idempotency and reconciliation                        |
| Move ERP functions in and switch the old ERP off         | Accept, per object type         | One authority per phase, a recorded cutover, the ledger last                     |
| People and AI on the same model                          | Accept for reading and drafting | The same catalog and read model                                                  |
| Decisions and actions recorded and audited               | Accept                          | `action_run` binds draft, approval, execution, and events                        |
| AI actions change state directly                         | Reject                          | ADR-0063: AI proposes, owner commands under human or policy review execute       |
| The ontology as the shared store of objects              | Reject                          | A second source of truth; the read model is a projection of candidates           |
| Functions as arbitrary code                              | Reject                          | Tenant code breaks audit, upgrades, and security; closed kinds compose instead   |
| A real-time digital twin of all operations               | Accept with qualification       | Each read states `dataAsOf`; no global freshness promise                         |
| No standard template forces the company's way of working | Accept with qualification       | The shape is fixed (typed, auditable, upgradeable); the content is the company's |

## Open questions

- Should object types be declared in manifests, or derived from released output schemas and
  catalog entries alone?
- Which actions move to the gateway first: the commands the Order-to-Cash process
  already calls, or the actions an AI adapter would draft first?
- Does `action_run` replace parts of existing audit trails, or sit beside them until one owner
  document defines the audit model?
- Should the gateway live in the process module, as above, or be bound at a composition root from
  handlers each module registers through its manifest?
- Which owner document would hold the ontology rules: a new `architecture/ontology.md`, or
  sections of `architecture-spec-v4.md` and `process-studio.md`?
