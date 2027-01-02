# ADR-0310: Let an Extension Declare Its Capabilities, Roles, and Situations

- Status: Accepted
- Implementation: Implemented
- Date: 2027-01-01
- Amends: ADR-0309 (the closed lists no longer name an extension)
- Compatible with: ADR-0031, ADR-0094, ADR-0180, ADR-0187, ADR-0199, ADR-0202
- Supersedes: None
- Amended by: ADR-0317 (an extension declares what it offers to outside applications)
- Superseded by: None
- Changes: `extensions/README.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - An extension is installed by its folder: [`./0309-install-an-extension-by-its-folder.md`](./0309-install-an-extension-by-its-folder.md)
> - Names of capabilities: [`./0031-capability-naming-and-business-verb-conventions.md`](./0031-capability-naming-and-business-verb-conventions.md)

## Context

Capabilities, proposed roles, and kinds of situations are closed lists, so that a misspelled name does not compile. Three of these lists
named the extensions of tumaata. An extension of somebody else had to change files of the core, and a new version of tumaata
would then conflict with those changes. The database also refused a kind of situation that the core did not know.

## Decision

1. **The manifest says what an extension adds**, in `capabilities` and `adds`: how far each capability can be limited, roles that a tenant can
   copy, capabilities for a role of the core, and kinds of situations with their flow, next step, and name in each language.

2. **The generator writes these values into the core**, in `extensions.gen.ts` of the authorization and situations modules. They are values and
   not imports, so the framework still knows no extension, and the lists stay closed types.

3. **No other file of the core names them.** The module check refuses it.

4. **Names of an extension from elsewhere start with its own name**, such as `royalty_statement_late`. Two extensions with the same name for a
   role, a situation, or a capability do not build together.

5. **The database accepts a kind of situation that it does not know.** It still checks where the kinds of the core belong.

6. **Process Studio reads its catalog from the manifests.** The released `actions` and `events` of every installed module are in it, also those of
   an extension. A flow that names a step of a removed extension fails its validation.

## Alternatives Considered

- **Names as free text, checked when the program runs:** rejected. A typing mistake in a permission check would show only in production.
- **Lists that an extension fills when the program starts:** rejected, as in ADR-0309. The types of the API would be lost.
- **Extensions may also take capabilities out of a role of the core:** rejected. Two extensions would then depend on their order.

## Consequences

- An extension needs no change in the core for its permissions, roles, or situations.
- The web application keeps the text of each next step itself. A new message code still needs its text in
  `apps/web/src/features/situations/texts.ts`, until the web application takes part in this.
- A role of the core that an extension adds to has the higher of both versions, so a copy from before shows what is new.
- The first catalog of Process Studio was a list by hand. It missed the events of `billing` and `situations`, which it has now.
- Outside applications, which are not part of a build, need another way to name what they report.

## Validation

- `tests/architecture/codegen.test.ts` fails when the generated files are stale, and `tests/architecture/modules.test.ts` when the core
  names something of an extension.
- `erp/modules/process/tests/studio.test.ts` offers the step of an extension, and refuses it after the extension is gone.
- An extension with its own capability, role, and situation was added as a folder: the source compiled without a change in the core. Without any
  of the four extensions it compiled too.
