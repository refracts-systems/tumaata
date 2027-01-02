# extensions

Modules that the core does not need live here, one directory per module, with the same shape as an
`erp/modules/<name>` module. Two questions decide the place
([ADR-0285](../docs/decisions/0285-place-a-module-by-what-the-core-needs.md)):

- Would selling, buying, stock, or the books be wrong or stop without it, for a company in any country?
- Would a core module have to read its facts to decide something, with no harmless answer when it is absent?

Two times no means an extension. `helpdesk`, `quality`, `governance`, and `localization_id` are tumaata's own; they are
released and supported with it. Modules of other developers and customers get the same place and the same rules.
Localizations are named `localization_<country>`
([ADR-0172](../docs/decisions/0172-keep-localizations-in-extensions.md)).

Extensions import only the public entry points of
`framework/` and `erp/` modules ([ADR-0091](../docs/decisions/0091-adopt-framework-and-flagship-erp.md)).

## Install and remove

An extension is part of a build when its folder is here
([ADR-0309](../docs/decisions/0309-install-an-extension-by-its-folder.md)). After you add or remove a folder, run
`pnpm run tumaata gen`, then build. Tables of an extension that was removed stay in the database.

`<name>/runtime.ts` exports `<Name>Runtime` with what the extension adds: its services, its answers to questions of core
modules, and a few lists.

Its manifest declares what it adds to the lists of the core
([ADR-0310](../docs/decisions/0310-let-an-extension-declare-its-capabilities-roles-and-situations.md)): `capabilities`, and
in `adds` how far each can be limited (`capabilityLimits`), roles to copy (`roles`), capabilities for a role of the core
(`roleCapabilities`), and kinds of situations (`situations`). `applicationChanges` names what an administrator may give to an
outside application besides reading, such as making a ticket
([ADR-0317](../docs/decisions/0317-answer-who-wrote-a-letter-and-take-work-from-outside.md)). Offer only what records something
from outside or what a person still works on. `gen` writes all of this into the core, and no file of the core
is changed by hand. An extension that is not released with tumaata starts the names of its roles and situations with its
own name. Its situations appear once `runtime.ts` contributes what detects them.

`objects` lists each kind of thing that others point at, such as `helpdesk.ticket`: its name, its word in Indonesian and
in English, and the capability that reads it
([ADR-0313](../docs/decisions/0313-give-every-kind-of-thing-one-name-that-its-owner-declares.md)). Events, situations,
lists, number series, approvals, and the sources of entries use that name, and the repository check refuses another one.

`contributeObjects` in `runtime.ts` shows such things to people
([ADR-0314](../docs/decisions/0314-let-an-extension-show-its-things-in-the-search-and-beside-documents.md)): in the search,
beside the documents they are about, and by name in a list of work. A source checks the rights of the caller itself. See
`helpdesk/src/objects.ts`. A thing that only some people may know of, such as a restricted note, gets no source.

## Rules

An extension owns its database objects in its own chain
([ADR-0136](../docs/decisions/0136-adopt-per-extension-migration-chains.md)):

- Schema in `<name>/db/schema.ts`, migrations in `<name>/db/migrations/`, configuration in
  `<name>/drizzle.config.ts`. Generate with
  `pnpm exec varlock run -- drizzle-kit generate --config=extensions/<name>/drizzle.config.ts --name <migration>`.
- Its journal is `system.extension_migrations_<name>`; the runner applies the core chain first, then
  each installed extension's chain.
- It writes only to the schemas `db/ownership.toml` assigns to it, keeps no foreign key into core,
  uses nothing of it in SQL but `system.search_vector` in an index,
  and gives every table a `tenant_id`. `pnpm run boundary:lint` checks the SQL.
