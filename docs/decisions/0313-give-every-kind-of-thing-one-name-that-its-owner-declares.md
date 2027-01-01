# ADR-0313: Give Every Kind of Thing One Name That Its Owner Declares

- Status: Accepted
- Implementation: Implemented
- Date: 2027-01-01
- Amends: ADR-0178 (the target of an overdue invoice), ADR-0312 (decision 2: where the name and the right come from)
- Compatible with: ADR-0094, ADR-0176, ADR-0310
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/integration-architecture.md`, `docs/architecture/process-studio.md`, `extensions/README.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Module manifests: [`./0094-adopt-module-manifest-registry-and-generator.md`](./0094-adopt-module-manifest-registry-and-generator.md)
> - The larger plan, not accepted: [`../proposals/operational-ontology.md`](../proposals/operational-ontology.md)

## Context

Situations, events, lists, number series, approvals, custom fields, and the source of a journal all say which thing an id belongs to. Each
part chose its own word. An order was `sales.order` in a list and `sales_order` in an event, an invoice was `billing.customer_invoice`,
`customer_invoice`, or `billing.document`, and nothing noticed. An extension or an outside application that follows one thing through these
parts needs to know all the words, and since ADR-0312 the names leave tumaata, where they are hard to change.

## Decision

1. **A module declares in its manifest each kind of thing that others point at:** one name, `<module>.<name>`, the word for it in Indonesian
   and in English, and the right of that module that lets someone read it. An extension does the same. Modules of the framework have no
   manifest, so approvals, authorization, and identity export the same list.

2. **That name is used wherever an id needs one.** An event says it in `aggregateType`, a situation in its subject and target, and the
   others in their own field. A check of the repository refuses a name that nobody declared.

3. **A name says exactly one thing.** `billing.document` is gone, because it meant four. Who asks for a chain of documents says which of the
   four it is, and a wrong one is not found.

4. **`toApplications` is a yes.** The object is that of the event, and the right is the one that reads the object.

5. **What is stored follows once.** Nobody uses tumaata yet, so nothing understands the older names.

Names that only one table uses, such as the `kind` of an invoice, and the names of queries and locks are not names of things and stay.

## Alternatives Considered

- **A table that translates the names:** rejected. It keeps every older word alive, and each new part has to remember to ask it.
- **A list in the core:** rejected. An extension could not add to it without a change in tumaata (ADR-0310).
- **Names typed as one union:** rejected for now. Modules would need the types of modules that depend on them, and the check finds the same mistakes.

## Consequences

- A declared name is a promise to extensions and applications. Changing one is a breaking change, and a new version of its events.
- The check reads the fields and constants that hold names today. A name in a field with a new word is found once that word is on its list.
- A purchase order that was confirmed, or an invoice that was rendered, before this change cannot be printed from its stored facts.
- Search, the chain of documents, and situations can take their words and rights from the same list later. They still have their own.
- The number series of payments keep a name for each direction and purpose, because they count separately.

## Validation

- `tests/architecture/modules.test.ts` checks the whole repository and refuses `billing.document`.
- `framework/modules/module/tests/manifest.test.ts` covers a foreign name, a repeated one, a missing word, and a right that is not declared.
- `tests/chains/order-to-cash.postgres.test.ts` and `procure-to-pay.postgres.test.ts` read the chain by the new names.
