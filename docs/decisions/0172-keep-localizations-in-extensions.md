# ADR-0172: Keep Localizations in Extensions

- Status: Accepted
- Date: 2026-12-11
- Implementation: Implemented
- Implemented in: `7d553463` (2026-12-11)
- Amends: ADR-0111 (the module moves from `erp/modules/localization_id` to `extensions/localization_id`)
- Compatible with: ADR-0016, ADR-0091, ADR-0136
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/plugin-architecture.md`, `extensions/README.md`,
  `docs/proposals/erp-module-parity-plan.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Jurisdiction localization: [`./0016-isolate-jurisdiction-localization.md`](./0016-isolate-jurisdiction-localization.md)
> - Indonesian localization: [`./0111-sequence-localization-id-on-public-contracts.md`](./0111-sequence-localization-id-on-public-contracts.md)
> - Framework and flagship ERP: [`./0091-adopt-framework-and-flagship-erp.md`](./0091-adopt-framework-and-flagship-erp.md)
> - Plugin architecture: [`../architecture/plugin-architecture.md`](../architecture/plugin-architecture.md)

## Context

ADR-0016 keeps every jurisdiction out of the shared modules and lets a localization ship either with
tumaata or as an operator-installed plugin. ADR-0111 builds the Indonesian localization only on public
entry points and places it in `erp/modules/localization_id`, next to Sales, Tax, and Accounting.

A reader of the repository takes `erp/modules/` as the jurisdiction-neutral flagship and
`extensions/` as modules built on its public contracts. The Indonesian localization is the second
kind: it owns no business document, no table, and no invariant of a neutral module, and every
dependency it has goes through `accounting`, `party`, and `tax` entry points. Placed in
`erp/modules/`, it reads as part of the core, and a developer writing a localization for another
country has no example in the place where other developers' modules live.

## Decision

1. **Localizations live in `extensions/`.** The Indonesian localization moves to
   `extensions/localization_id`, with layer `extensions` in its manifest. Its module name,
   capabilities, HTTP group, and routes do not change.

2. **One directory per localization, named `localization_<country>`.** A localization for Brazil is
   `extensions/localization_br`. Directories stay flat, as `extensions/README.md` requires, so the
   module tooling reads every localization the way it reads every other extension. A module that
   extends one localization, such as an electronic-invoice exchange, is its own extension and uses
   only the public entry points that localization releases.

3. **Indonesian stays released with tumaata.** Being in `extensions/` changes where the code lives,
   not its support: the Tumaata release builds, migrates, tests, and supports `localization_id` like
   the flagship modules, which is the "core module released with tumaata" form of ADR-0016. The
   runtime composition root keeps wiring it, as it wires the helpdesk extension.

4. **No privileged hook.** `boundary:lint` forbids `erp/` modules from importing `extensions/`, so a
   neutral module cannot reach into a localization, and a localization reaches the neutral modules
   only through the extension points every localization can use: chart templates (ADR-0096), tax
   codes and dated rates (ADR-0119), identifier schemes, custom fields (ADR-0109), and versioned
   integration adapters (ADR-0013). If the next localization needs something only Indonesia can do,
   the neutral module releases a new extension point.

## Alternatives Considered

- **Keep it in `erp/modules/`.** Correct by contract, but the directory says otherwise, and the
  example for other countries sits among the core modules.
- **Nest localizations as `extensions/localization/<country>`.** Groups them in one folder, but the
  module, schema-ownership, and code-generation tooling read `extensions/<name>/` one level deep, so
  nesting needs tooling changes for a grouping the name prefix already gives.
- **A separate top-level `localizations/` directory.** A fourth layer for modules that already follow
  the extension rules, with no rule of its own to enforce.

## Consequences

- `erp/runtime/modules.gen.ts` imports the module from `extensions/`; `erp/runtime/layers.ts`,
  `tests/support/erp-layers.ts`, and the localization chain test import it from the new path.
- `boundary:lint` now enforces decision 4: an `erp/` module importing the localization fails.
- `extensions/README.md` and `plugin-architecture.md` name localizations as extensions, and the parity
  plan rows point to the new path.
- The localization owns no schema, so no migration chain moves. A future localization that owns
  tables gets its own chain under ADR-0136.
- Accepted ADRs that name `erp/modules/localization_id` keep their wording; this ADR records the move.
