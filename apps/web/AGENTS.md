# apps/web rules

Frontend-specific rules; repository-wide rules are in the root [`AGENTS.md`](../../AGENTS.md).
Architecture: [`frontend.md`](../../docs/architecture/frontend.md),
[`design-system.md`](../../docs/architecture/design-system.md),
[ADR-0010](../../docs/decisions/0010-use-vite-solidjs-spa.md).

- Before implementing or reworking Solid UI, consult the local Solid source at `vendor/solidjs`; for
  routing changes, also `vendor/solid-router`. These ignored clones are references, not dependency
  sources. If missing, clone `https://github.com/solidjs/solid.git` and
  `https://github.com/solidjs/solid-router.git` there and check out the tags matching the versions in
  `apps/web/package.json` before relying on their behavior.
- `apps/web/` is a Vite-based SolidJS 2.0 SPA. Server functions, SSR, and reactive Server Components
  are open options: adopt one for a concrete need and record it in an ADR. The backend stays the
  authority for authorization and domain state.
- Use Solid Router by default and keep router-specific types behind frontend routing abstractions.
- Remote server state uses TanStack Solid Query; use TanStack Solid Table, Virtual, and Form for
  their specific concerns. Do not mirror query results into unrelated signals or global stores.
- Effect integration defaults to Solid's native reactive graph plus a Solid Context-carried
  `ManagedRuntime` ([ADR-0072](../../docs/decisions/0072-prefer-native-solid-reactivity-for-effect-integration.md)).
  Use Effect Atom only as an explicit opt-in, and never mirror the same fact across both systems.
- Reuse the shell and a Product Pattern; do not add page-specific navigation. The form designer
  (`/document-designer`, ADR-0235) is the one page that stands without the shell. Its compact control size and its look belong to it
  alone (ADR-0236).
- Keep route loaders thin: parse input, invoke feature logic, render. Validate API and route
  boundaries with Effect Schema.
- Never import backend implementation modules, Drizzle tables, or repositories. Business policy and
  authorization enforcement stay in the backend. The form template and the document engine are shared
  code; reach the engine through `src/shared/document-engine`, which runs it in a worker.
- Preserve accessibility, keyboard navigation, and semantic HTML.
- Look and feel: the maintainer's instruction, then the mockups, then the code
  (`design-system.md` §1). Change a visual value in `src/ui/` without an ADR, and never add a test
  that pins one.
- Web-only dependencies belong in `apps/web/package.json` with exact pins.
- Build and check: `pnpm --filter @tumaata/web run check` and `... run build`.
- Before delivering a screen, follow the [`ui-delivery-gate`](../../.agents/skills/ui-delivery-gate/SKILL.md) skill.
- Before using ui-sdk (ADR-0142), follow the [`ui-sdk`](../../.agents/skills/ui-sdk/SKILL.md) skill
  and read `node_modules/@ui-sdk/solid/docs/llms.txt` under `apps/web`. To build a new component, also
  search `core.md` in that folder by heading and read `rendering.md` next to it. The skill is
  vendored third-party guidance (`skills-lock.json`); tumaata's AGENTS.md files and ADRs win.
