# ADR-0309: Install an Extension by Its Folder

- Status: Accepted
- Implementation: Implemented
- Date: 2027-01-01
- Amends: ADR-0094 (the composition of an extension is generated too)
- Amended by: ADR-0310 (an extension declares its capabilities, roles, and situations)
- Compatible with: ADR-0091, ADR-0136, ADR-0164, ADR-0172, ADR-0285
- Supersedes: None
- Superseded by: None
- Changes: `extensions/README.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Manifests and the generator: [`./0094-adopt-module-manifest-registry-and-generator.md`](./0094-adopt-module-manifest-registry-and-generator.md)
> - What belongs in an extension: [`./0285-place-a-module-by-what-the-core-needs.md`](./0285-place-a-module-by-what-the-core-needs.md)

## Context

No core module imports an extension (ADR-0091). The composition root did: `erp/runtime/layers.ts` named the Layers of all four
extensions, where each one belonged. Without the folder of any of them, the product did not compile. A company outside Indonesia
had to ship Indonesian rules, and a developer of an extension had to change a file of the core.

## Decision

1. **The folder is the installation.** An extension is part of a build when its folder is in `extensions/` and
   `pnpm run tumaata gen` has run. Taking it out is removing the folder and generating again.

2. **An extension says what it adds in `runtime.ts`**, which exports `<Name>Runtime`:

   | Field              | What it is                                                                                                                                     |
   | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
   | `services`         | The Layer with its own services. It may use every service of the core                                                                          |
   | `contributions`    | Answers to what core modules ask of whoever is installed: situations, open work of a member, checks on stock, charts of accounts, number rules |
   | `approvalSubjects` | What it asks approval for                                                                                                                      |
   | `ruleReaders`      | The kinds of rule it keeps, and who may read their history                                                                                     |
   | `situationsWorker` | What the worker must be allowed to read for its situations                                                                                     |

3. **Only generated files of the runtime name an extension.** `boundary:lint` refuses it in any other file there.

4. **A core module asks through a list with a harmless answer when it is empty.** Extensions add to a list and do not replace it, so two
   localizations can be installed. A check on stock has one answer, and the last extension in the order of names gives it.

5. **Removing an extension from a build leaves its data.** Its schema and its migration journal stay in the database, so it can come back.

## Alternatives Considered

- **Find extensions when the program starts:** rejected, as in ADR-0094. The types of the API and of the Layers would be lost, and a missing
  requirement would show only in production.
- **One switch per company:** a different need. ADR-0308 turns a change on for a company, and capabilities decide who sees what.

## Consequences

- A build holds only what it needs, which also matters for Cloudflare Workers (ADR-0164).
- Capabilities, role templates, and kinds of situations of an extension come from its manifest
  ([ADR-0310](./0310-let-an-extension-declare-its-capabilities-roles-and-situations.md)).
- The tests of an extension in `tests/` need its folder. A build without it runs without them.

## Validation

- Without any of the four folders, the migrator, `bootstrap`, the API, and the event and situations workers start on an empty database, and
  every source file that is not a test compiles.
- `tests/architecture/codegen.test.ts` fails when the generated files are stale.
