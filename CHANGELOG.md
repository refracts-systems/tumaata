# Changelog

What changed for people who use or run tumaata, newest first. Each version links to its full notes, which list the
changes by module and the steps an upgrade needs. Versions follow [Semantic Versioning](https://semver.org); while the
major version is 0, a minor version may break what came before.

## 0.5.0, in preparation

- Goods can be followed by lot and serial from supplier to customer, held, and recalled.
- Supplier bills that differ or repeat, goods that never come, returns, and advances can be handled.
- Approvals run in steps, and access is given by role for one legal entity or warehouse.
- Indonesian tax invoices are exported for Coretax, and income tax is withheld.
- Companies design and print their own documents.
- Helpdesk, quality, governance, and the Indonesian localization ship as extensions.
- **Breaking:** the former product name is gone from variables, headers, and packages.

[Full notes](./.github/release-notes/v0.5.0.md)

## 0.4.0, November 24, 2026

- Order-to-cash and procure-to-pay run end to end, with the first web workspaces.
- Credit limits, Indonesian accounts and tax codes, bank statements, and imports at a cutover.
- **Breaking:** two earlier migrations were edited, so start with an empty database.

[Full notes](./.github/release-notes/v0.4.0.md)

## 0.3.0, October 18, 2026

- The toolchain moved to Node.js 24 and pnpm.

[Full notes](./.github/release-notes/v0.3.0.md)

## 0.2.0, August 31, 2026

[Full notes](./.github/release-notes/v0.2.0.md)

## 0.1.0, August 13, 2026

- First baseline of identity, authorization, inventory, documents, and events.

[Full notes](./.github/release-notes/v0.1.0.md)
