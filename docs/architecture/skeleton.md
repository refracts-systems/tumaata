# tumaata Skeleton Architecture

> **Status:** Canonical design target; the adapter is not activated and `skullet` is not installed
>
> **Owns:** skeleton loading presentation, Skullet runtime measurement, the adapter boundary,
> loading-state semantics, and skeleton accessibility.
>
> **Related documents**
>
> - Frontend architecture: [`./frontend.md`](./frontend.md)
> - Design system: [`./design-system.md`](./design-system.md)
> - Skeleton decision: [`../decisions/0160-adopt-skullet-for-skeleton-loading.md`](../decisions/0160-adopt-skullet-for-skeleton-loading.md)
> - Scope and delay: [`../decisions/0163-keep-open-tabs-recoverable-and-skeletons-within-scope.md`](../decisions/0163-keep-open-tabs-recoverable-and-skeletons-within-scope.md)
> - The Solid wrapper: [`../decisions/0280-use-the-solid-wrapper-of-skullet-from-the-first-screen.md`](../decisions/0280-use-the-solid-wrapper-of-skullet-from-the-first-screen.md)
> - Native Solid 2 and Effect integration: [`../decisions/0072-prefer-native-solid-reactivity-for-effect-integration.md`](../decisions/0072-prefer-native-solid-reactivity-for-effect-integration.md)
> - Mockups and the canvas adapter: [`../design/tumaata/README.md`](../design/tumaata/README.md)
> - Skullet: <https://skullet.lochie.me>
> - Documentation boundaries: [`../documentation-boundaries.md`](../documentation-boundaries.md)

## 1. Core decision

Every loading state in tumaata follows the Skullet approach
([ADR-0160](../decisions/0160-adopt-skullet-for-skeleton-loading.md)). The real component is laid
out with the closest data available, Skullet measures what the browser drew, and it paints one bar
per text line and one block per image, control, or painted box. There is no hand-drawn skeleton,
capture run, geometry artifact, or registry.

The dependency flow is:

```text
application feature
        |
        v
tumaata-owned Skeleton boundary (apps/web/src/ui/)
        |
        v
skullet/solid
```

Only the `Skeleton` boundary imports `skullet`. Until upstream releases its Solid wrapper, `skullet` is a copy of
the proposed one in `packages/skullet`, which arrives in the same change as the boundary and is deleted after the
release ([ADR-0280](../decisions/0280-use-the-solid-wrapper-of-skullet-from-the-first-screen.md)).

## 2. What loads and what stays

The shell never becomes a skeleton: the top bar, the open-document tabs, and the spine stay real
and usable ([ADR-0159](../decisions/0159-adopt-a-spine-and-open-document-tabs-in-the-shell.md)).

| Situation | Skeleton region |
|---|---|
| A screen opens and has no data yet | The whole of `main` |
| A screen has data and one list or panel waits | That list or panel only |
| Background refetch of data already shown | None; the content stays |
| Empty result | None; the empty state shows |
| Failure | None; the error state shows |

The skeleton takes its shape from the data already on screen, and otherwise from sample data the feature
passes. Data on screen must belong to the current scope and the current user
([ADR-0163](../decisions/0163-keep-open-tabs-recoverable-and-skeletons-within-scope.md)); when none
does, a sample is used.

A region is marked busy as soon as a foreground read with no permitted content starts, but the
skeleton is drawn only after 120ms, a starting value. A read that finishes sooner shows its result
with no skeleton. When a view's scope, user, tenant, or permissions change, the old content is
cleared before the first frame of the new view; it never stays on screen while the new read waits.

## 3. Ownership

This architecture follows [ADR-0072](../decisions/0072-prefer-native-solid-reactivity-for-effect-integration.md):

| Owner | Skeleton responsibility |
|---|---|
| TanStack Solid Query | remote pending state, refetch, and server snapshots |
| Solid | the `loading` projection, component lifecycle, observer cleanup, and disposal |
| Skullet | measuring the laid-out content and drawing the skeleton layer |
| tumaata UI | the public contract, semantics, accessibility, and theme values |

`loading` is a projection of Query state, not a second loading store: it is true while a foreground
read runs and the view has no permitted content for its current key. `query.isPending` alone is not
enough: placeholder data reports success, and a refetch with data on screen is not a load. Query
`placeholderData` and `keepPreviousData` are never taken from another scope or document.
`Skeleton` never receives a `ManagedRuntime`, runs Effect programs, or reads a Query cache.

## 4. Public Solid contract

```ts
type SkeletonProps = {
  loading: boolean
  sample?: () => JSX.Element
  children: JSX.Element
  class?: string
}
```

`sample` renders the content with sample data when none is on screen. The contract exposes no Skullet type, theme object, or measurement
API.

## 5. Measurement and drawing

The boundary passes `loading` to Skullet, never `data`, because with `data` Skullet also covers content during a
background refetch. While `loading` is true, the boundary and Skullet:

1. renders the children (or the sample) and lets the browser lay them out;
2. marks the region loading, sets `aria-busy="true"` and `inert`, and appends one layer marked
   `aria-hidden="true"` and `pointer-events: none`;
3. measures the region and draws text lines and blocks into the layer;
4. redraws on resize and when web fonts finish loading; and
5. removes the layer, the attributes, and the observers when `loading` turns false or the
   component unmounts.

The canvas adapter `skullet-tumaata.js` in `docs/design/tumaata/mockups/` does exactly this for a
`data-skullet="loading"` attribute and is the reference for the application adapter.

## 6. Look and motion

Values follow the mockups and the maintainer, not this document. Today: base `#ECECEF`, a white
highlight at 70% opacity, a slow shimmer, and 6px line radius; blocks keep the radius of the box
they stand for.

The shimmer is a loading indicator, not interface motion. It may loop, it holds still under
`prefers-reduced-motion`, and the 320ms duration floor does not apply to it. The reveal of real
content stays within the motion tokens.

## 7. Accessibility

- One polite status message announces loading for the region; individual bars are never announced.
- The loading region carries `aria-busy="true"` and is `inert` so focus cannot enter stale controls.
  Before the region turns `inert`, focus inside it moves to a stable control or heading outside it,
  and returns only if that control still exists and the user has not moved focus meanwhile.
- The status message lives outside the busy region, and several waiting regions share one message.
- The layer is `aria-hidden="true"`.
- Bars keep at least 3:1 contrast against their surface where they convey layout.
- Layout must not shift when the skeleton is replaced by content.

## 8. Privacy

A shape reveals how many rows a view had, so none is kept: the boundary always sets `remember={false}`, and
nothing is written to `localStorage` or any other store. A change of tenant, user, scope, or permission creates the
region again, so nothing of the previous one remains
([ADR-0163](../decisions/0163-keep-open-tabs-recoverable-and-skeletons-within-scope.md)).

## 9. Dependency rules

Skullet's React, Vue, and Svelte peers are optional; none may be installed. Forbidden imports:

```text
feature  -> skullet
domain   -> skullet
runtime  -> skullet
feature  -> skullet/react | skullet/vue | skullet/svelte
Skeleton -> ManagedRuntime / domain service / Query client internals
```

`skullet` is pre-1.0; every upgrade is reviewed and its API change stays inside the adapter. The copy in
`packages/skullet` changes only to a newer commit of the proposed wrapper, never by hand (ADR-0280).

## 10. Validation gates

The adapter is activated only when these pass:

- Solid typecheck and production build, with no React, Vue, or Svelte in the bundle or lockfile;
- `Skeleton` tests for pending, ready, empty, error, and background refetch;
- `aria-busy`, `inert`, `aria-hidden`, status announcement, zoom, and reduced-motion checks;
- nothing of Skullet in `localStorage`;
- no text or figure of the previous scope in the DOM after a scope change, also when the old
  response arrives last;
- no skeleton for a read that finishes within the delay; and
- unmount and interruption cleanup of observers and the layer.

Until then, screens may use native or CSS-only loading states without claiming Skullet activation.
