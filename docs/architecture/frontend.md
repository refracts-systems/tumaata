# Frontend Architecture

> **Status:** Canonical and active, compacted to the rules that shape frontend code.
>
> **Owns:** frontend runtime shape, state ownership, routing, server state, contract validation, and
> presentation-layer constraints.
>
> **Related:** [`./design-system.md`](./design-system.md) · [`./authorization.md`](./authorization.md) ·
> [`./process-studio.md`](./process-studio.md) · [`../development/testing.md`](../development/testing.md) ·
> ADRs [0010](../decisions/0010-use-vite-solidjs-spa.md),
> [0024](../decisions/0024-adopt-effect-schema-as-canonical-contract-schema.md),
> [0048](../decisions/0048-define-effect-application-architecture-and-frontend-state-ownership.md),
> [0072](../decisions/0072-prefer-native-solid-reactivity-for-effect-integration.md),
> [0086](../decisions/0086-promote-solid-effect-bridge-to-production-boundary.md)

## Decision

The frontend is an API-first Vite and SolidJS 2.0 SPA, deployed separately from the backend, with a
router, TanStack Solid Query for selective server-state caching, Effect Schema contracts, an Effect
application model, and the tumaata design system ([`design-system.md`](./design-system.md)).
Solid 2.0 moved server functions into the core, retired SolidStart, and has announced reactive Server
Components. None of that is adopted here today, and none of it is ruled out: adopt a server feature
when a concrete requirement needs it, and record it in an ADR. Whatever is adopted, the backend stays
the authority for authorization and domain state, and a server-side frontend layer is not a second
security boundary. The DOM owns semantics and interaction; no business value or action exists only in
pixels.

## Application architecture

Solid owns DOM projection and local ephemeral state, never business semantics or authorization. Effect
and Effect Schema are the application runtime and contract language; where a workflow needs explicit
coordination, use `Message → transition(Model, Message) → Command → result Message`. A browser Message
is not a backend domain event: a click requests a public command, and the owning domain authorizes and
commits the fact. Components never mutate authoritative state with local setters; they request the
command and render the result. The Solid 2 × Effect bridge is `apps/web/src/shared/solid-effect.ts`:
a Solid Context scopes one `ManagedRuntime` per active tenant session, disposal interrupts reads, and
actions keep typed failures and compensation.

| State | Owner |
|---|---|
| Authoritative domain state | Backend domain, PostgreSQL, or the ledger; the browser renders decoded projections |
| Workflow state | Effect Model and transitions |
| Remote server state | TanStack Solid Query; never mirrored into other stores |
| Presentation state | Solid signals, memos, stores, context |
| Shareable navigation state | Router plus Effect Schema |

## Language and locale

The interface has two languages, Indonesian (default) and English, both complete; a screen uses one.
The user chooses, the tenant sets the default for new users, and language never affects permissions.
Number, money, and date formats follow the entity's locale (`id-ID`), not the language. Master data
is not translated. The server sends stable message codes with parameters and the client translates.
Interface text uses Lingui ([ADR-0279](../decisions/0279-use-lingui-for-interface-text-from-the-first-screen.md)):
the wording lives in one `.po` file per language beside its owner, and code holds only a stable identifier, a
comment for the translator, and values. Screens reach text only through `apps/web/src/shared/i18n`. A text
missing in either language fails CI, with no fallback to the other. A sentence belongs to the feature that shows it. The name of a code, such as
a status, type, or severity, belongs to the module that defines the code: it writes the name in both
languages with a one-line definition (`src/words.ts`), and the web receives it with the generated contracts
([ADR-0180](../decisions/0180-let-each-module-own-the-words-of-its-codes.md)). Internal notifications use the recipient's language; outbound
documents use a language per party or template, and regulated documents follow localization rules.
Terms and tone are in [`../design/DESIGN.md`](../design/DESIGN.md)
([ADR-0144](../decisions/0144-adopt-indonesian-and-english-interface-languages.md)).

**Decided, not yet built:** the `.po` files and Lingui's configuration arrive with the first screen
that is built or rebuilt. Until then the application is English only, apart from the situations
feature. Lingui's Solid 2 package is already in `packages/lingui-solid`.

## Boundaries

The browser must not connect directly to PostgreSQL, and no frontend code imports backend internals:
`apps/web` uses shared public contracts, features, infrastructure, and the public API, never repositories,
Drizzle tables, transaction services, backend-only Layers, or worker code. Two entry points are shared
code without a backend in it, which the browser runs too
([ADR-0235](../decisions/0235-design-documents-with-one-wasm-layout-engine.md)):
`framework/foundation/document-template/mod.ts` and `framework/platform/document-engine/mod.ts` with its
`engine.wasm.gz`. `tooling/architecture.ts` names them; another one needs a decision. Everything entering the
frontend from an API, storage, plugin, import, or third party is untrusted and decoded through shared
Effect Schema contracts, including typed route search. Solid Router is the default; the route layer
parses input, invokes a feature query or command, and renders, with no business validation or
authorization.

## Server state, forms, and structure

Use Solid async composition for simple reads and TanStack Solid Query for cache-worthy state (lookups,
large filtered collections, shared details, multi-query invalidation). Query keys are deterministic,
tenant-aware, and built from validated input via `createServerQuery`; each connected route owns its query
client for the active tenant session. TanStack Solid Form sits behind tumaata fields (`Form`,
`MoneyField`, `QuantityField`, `PartyField`, `FieldArray`) and owns no business invariant; client
validation never replaces server validation. Code is organized by capability under `apps/web/src/`
(`app/`, `routes/`, `features/<domain>/`, `shared/`, and shared UI in `ui/`). Components render state,
collect input, invoke commands, and show typed failures; accounting, pricing, authorization, transaction,
inventory, workflow-durability, and idempotency rules belong to the backend.

## Situation-oriented operational UI

A screen shows what needs attention and the authorized command that advances it; a situation is a
frontend composition, never a domain entity. Each module's
`apps/web/src/app/modules/<module>.workspace.ts` sidecar declares its navigation, and
`pnpm run tumaata gen` emits `routes.gen.ts` (ADR-0094); framework pages stay in `shell.tsx`. State that
must survive a deep link is typed router state; ephemeral selection stays in Solid. Look and patterns:
[`design-system.md`](./design-system.md).

### Role home

The home layout derives from the person's capabilities and flows; the user may override it. It
grants nothing; an unreadable block is left out or shown as denied, never as zero
([ADR-0147](../decisions/0147-derive-the-role-home-and-let-users-override-it.md)). Built today: one
fixed layout.

## Process Studio, authorization, and errors

Process Studio screens are features over public contracts that inherit the shell
([`process-studio.md`](./process-studio.md)); they do not hard-code domain capabilities or run process
semantics in the browser, and every drag action has a keyboard alternative. Hiding or disabling controls
from a permission summary is UX only: the backend repeats every check, hidden controls and route guards
are not security boundaries, and tenant switching invalidates tenant-scoped caches. Show a safe denial's
typed explanation, never provider tuples, policies, credentials, SQL, or object-existence signals.
Distinguish validation, 401, 403, safe 404, business and concurrency conflict, transport failure, and
defects rather than one generic toast, and treat a stale permission decision as unavailable, not allowed.

## Accessibility, performance, and testing

Core workflows have semantic HTML, keyboard navigation, visible focus, labels, accessible validation,
reduced-motion support, and text alternatives for visualizations
([Design System §5](./design-system.md#5-floors)). Optimize from measurements, with server-side
filtering and pagination and route-level splitting. Test with the smallest useful mix of unit, schema,
component, accessibility, integration, and end-to-end tests that assert visible behavior and public
contracts.
