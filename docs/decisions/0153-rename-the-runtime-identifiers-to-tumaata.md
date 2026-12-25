# ADR-0153: Rename the Runtime Identifiers to tumaata

- Status: Accepted
- Date: 2026-12-03
- Implementation: Implemented
- Implemented in: `d77a2e72` (2026-12-03)
- Amends: ADR-0152 (decision 5)
- Compatible with: ADR-0131
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/api.md`, `docs/architecture/document-rendering.md`,
  `docs/architecture/postgresql-19-architecture.md`, `docs/deployment/README.md`,
  `docs/development/windows-wsl.md`, `docs/operations/authentication.md`,
  `docs/operations/database-roles.md`, `docs/operations/postgresql-19.md`,
  `docs/roadmap/alchemy-domain.md`, `deploy/entry/README.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The rename: [ADR-0152](./0152-rename-the-product-to-tumaata.md)

## Context

ADR-0152 left the names that live outside git or travel on the wire for a second change. On
2026-12-03 the repository had no configured deployment environment, variable, or secret on GitHub,
the development machine had no container or volume under the former name, and the JSON columns of
its development databases held no value containing it.

## Decision

The owner decided on 2026-12-03 to rename all of them in one change.

1. Environment variables are `TUMAATA_*`. The former `RITSEI_*` names are not read.
2. The default database name, the role names in the role document, and the databases and schemas
   that tests and tooling create use `tumaata`.
3. The transaction setting is `tumaata.tracked_identity`. A new migration replaces the trigger
   function; the applied migration is unchanged. The function accepts only the new name.
4. The headers are `x-tumaata-consistency-token` and `X-Tumaata-Communication-ID`. The former
   headers are not accepted.
5. The renderer version is `tumaata-pdfnative@4`. The PDF adapter version number is unchanged, but
   the version string is part of the render fingerprint, so this is a new renderer identity.
6. Browser storage keys use `tumaata`. A theme stored under the former key is still read until a new
   choice is stored.
7. The OIDC audience and client ids in examples, the default sender id of the test layer, the
   Compose project and volume, and the pilot network use `tumaata`.

## Alternatives Considered

- **Read both spellings for one release.** Rejected: nothing deployed needs it, and each fallback
  would have to be removed later.
- **Keep the renderer version as an opaque identifier.** Rejected: no stored render request was
  found, so renaming costs least now.

## Consequences

### Positive

- One spelling in configuration, protocol, and database.

### Negative

- Environment files, identity provider registrations, and API clients that use a former name must
  be changed by their operator.
- A login that is between redirect and callback during the upgrade must be started again.
- A render request staged under the former renderer version is rejected, and an invoice email
  previewed with the former header is not sent.

### Risks

- An instance of the former code that runs after the migration cannot move stock of a lot or serial
  item. Stop it before migrating.
- The new code cannot do so on a database that has not run the new migration. Migrate each existing
  database before running the code against it.
- Existing databases, roles, data directories, and volumes keep their names; nothing renames or
  deletes them. [`../../deploy/entry/README.md`](../../deploy/entry/README.md) describes the volume
  copy.

## Validation

All checks pass on the renamed tree. The former name remains in applied migrations, recorded build
artifacts and evidence, ADR-0152 and this ADR, the owner's statement of the name, the theme key that
is still read, and the upgrade notes for former volumes and data directories.

## Related Documents

- [ADR-0131](./0131-adopt-lot-and-serial-tracking.md)
