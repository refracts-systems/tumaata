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
modules, and a few lists. The capabilities and the kinds of situations of a new extension still have to be added to
the closed lists in `framework/modules/authorization` and `erp/modules/situations`.

## Rules

An extension owns its database objects in its own chain
([ADR-0136](../docs/decisions/0136-adopt-per-extension-migration-chains.md)):

- Schema in `<name>/db/schema.ts`, migrations in `<name>/db/migrations/`, configuration in
  `<name>/drizzle.config.ts`. Generate with
  `pnpm exec varlock run -- drizzle-kit generate --config=extensions/<name>/drizzle.config.ts --name <migration>`.
- Its journal is `system.extension_migrations_<name>`; the runner applies the core chain first, then
  each installed extension's chain.
- It writes only to the schemas `db/ownership.toml` assigns to it, keeps no foreign key into core,
  and gives every table a `tenant_id`. `pnpm run boundary:lint` checks the SQL.
