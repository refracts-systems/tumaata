# Proposal: Open Tabs, Drafts, and Sessions

> **Status:** Proposal, 5 December 2026. Nothing here is built, and nothing here is a current rule.
> The screen rules it serves are in
> [ADR-0163](../decisions/0163-keep-open-tabs-recoverable-and-skeletons-within-scope.md),
> [`design-system.md`](../architecture/design-system.md), and
> [`skeleton.md`](../architecture/skeleton.md).
>
> **Related:** [`../architecture/frontend.md`](../architecture/frontend.md) ·
> [`../architecture/state-and-consistency.md`](../architecture/state-and-consistency.md) ·
> [`../architecture/identity-and-principals.md`](../architecture/identity-and-principals.md) ·
> [`./scope-sla-and-work.md`](./scope-sla-and-work.md)

This page records where the state behind the open-document tabs could live, how drafts could save,
and how a window could learn that access or data changed. It is based on a second review answering
two briefs on 5 December 2026. The types and tables are sketches, not code or migrations.

## Conflicts with earlier decisions

These must be settled by the owner before any of this is built.

| Earlier decision | What the review proposes | Open question |
| --- | --- | --- |
| ADR-0162 decision 1: the last scope is remembered for the next session | The tab row lives in `sessionStorage`, which a closed browser forgets; `localStorage` only for generic display preferences | Keep the last scope as a server-side user preference, or as an opaque id in `localStorage`? |
| Each module owns its tables, and drafts are a state of the module's own document (`SAL-ORDER-1`, `SAL-QUOT-2`) | One `document_draft` table owned by a "document module" for every kind | Rejected as proposed: no such module exists, and it would mutate other modules' facts. Each module keeps its own drafts; is a shared save contract worth extracting once two modules use it? |
| DESIGN.md: Ctrl+S saves a draft | Autosave about 800ms after typing stops, plus Ctrl+S | Autosave for every form, or only for long ones? |
| `frontend.md`: shareable navigation state is router state; server state stays in Query | The URL names only the active view; the tab row, origins, and scroll anchors are per-window state | Agreed in principle; which list filters are safe to put in a shared URL? |
| `skeleton.md` before ADR-0163: shapes in `localStorage` | Shapes in memory only | Settled by ADR-0163; recorded here for the Skullet upgrade review |

## 1. Where tab state lives

| Place | Holds | On reload or a new device |
| --- | --- | --- |
| URL | The active view: `/t/<tenant>/dokumen/<kind>/<id>`, or a list or board with `scope`, `period`, and agreed filters | Wins over everything else. Never holds the tab row or a draft. |
| Window memory | Tab order, origins, focus, scroll anchors, typing not yet saved, Query cache, authorized titles | Lost when the window closes. |
| `sessionStorage`, versioned | A minimal manifest per user and tenant: opaque ids, route kind, scope, order, safe filters, anchor | Every restored tab is authorized again before its title or content loads. A broken or full store starts from the URL and "Perlu tindakan". |
| PostgreSQL | Drafts and their revisions, in the module that owns the document | A saved draft can be reopened anywhere from the drafts list. A new device starts its own row. |

Free search text, filters that name a person, and scroll position never go into a URL. Search
results, storage entries, `history.state`, and messages between windows are never evidence of
permission.

```ts
type Scope = { kind: "group" | "entity" | "unit"; id: string }
type Target =
  | { kind: "document"; docType: string; id: string }
  | { kind: "workspace"; page: string; view: string; scope: Scope }
type TabDescriptor = {
  key: string
  target: Target
  originKey?: string
  filters: { period?: string; status?: string }
  anchor?: { rowRef?: string; offsetPx: number }
}
type Manifest = { schema: 1; namespace: string; ordered: TabDescriptor[] }
```

The namespace changes with the principal, the tenant, and the session generation, so a manifest
from another user or tenant is never read.

## 2. Router and history

| Event | Router operation |
| --- | --- |
| Switch tab, open a document, apply a scope or period | One push. Save the leaving view's state first. |
| Type a filter, scroll, move focus, click the current tab | Local only; a shareable filter may replace the URL after a debounce. |
| Back, Forward, or a deep link | Find or create the authorized tab for that location; restore filters from the URL, then the row anchor once data and the virtualizer are ready. No new push. |
| Close a background tab | Update the manifest only. |
| Close the current tab | Replace to the next tab (ADR-0163 decision 1). Back may reopen the closed document after authorization. |

The router is the only writer of history. `@solidjs/router` 2.0.0 offers `useLocation`,
`useNavigate`, and `useBeforeLeave`; route guards, tab closing, and the phone list share one draft
decision.

## 3. Drafts

**Exists.** Sales orders and quotations already have a draft state in their module, and canonical
aggregates carry a monotonic version
([`state-and-consistency.md`](../architecture/state-and-consistency.md#aggregate-version)).

**Proposed.**

- A draft may be incomplete and has no document number. From a group it carries the legal entity
  chosen explicitly (ADR-0162 decision 4).
- Save sends `expected_version` and a command id. Two windows saving version 8 produce one version 9
  and one conflict that shows what changed without overwriting local input.
- One save in flight per draft per window; later edits coalesce. The tab is clean only up to the
  edit generation the server acknowledged.
- `beforeunload` is attached only while unacknowledged edits exist. The browser controls that
  dialog, and a killed mobile tab may lose them.
- Issuing a document is a separate command that states its effect first ("Terbitkan faktur di PT
  Maju Jaya dan catat piutang"). Ctrl+S never issues.

## 4. Windows, sessions, and access

- Each window keeps its own row and focus. A window opened from another copies its
  `sessionStorage` once, then runs alone; "open in new window" uses `noopener` and a fresh instance
  id.
- A `BroadcastChannel` carries only signals (document changed, permission changed, signed out) with
  opaque ids. The receiver asks the server. Windows also revalidate on focus, on reconnect, and
  before a command.
- On 403 or 404 the tab shows "Dokumen tidak tersedia", and the descriptor, title, Query cache,
  shape, edit buffer, and recent-history entry for it are dropped. In-flight reads are cancelled and
  a raised epoch rejects late responses.
- On 401 the screen locks and sensitive data is cleared. Signing out or switching tenant empties the
  old namespace, channel, and caches. A page restored from the back-forward cache stays covered until
  identity and permissions are confirmed.
- The browser title stays generic ("Dokumen · tumaata") where a business title must not stay in the
  browser's history.

## 5. Skeleton adapter

`skullet@0.0.3` exports no Solid adapter, and the proposed upstream wrapper
([lochie/skullet#49](https://github.com/lochie/skullet/pull/49)) was open when reviewed; its refetch
path can copy shown content, which ADR-0163 forbids across scopes. The adapter stays tumaata's own
over the vanilla `Reveal`. A feature maps permission, request identity, and Query metadata to one
phase:

```ts
type ReadMeta = {
  access: "checking" | "denied" | "allowed"
  visible: "none" | "empty" | "content" // authorized result for the current key only
  request: "disabled" | "offline" | "foreground" | "background" | "idle"
  failed: boolean
}
const phase = (m: ReadMeta) =>
  m.access !== "allowed" ? m.access
  : m.visible !== "none" ? m.visible
  : m.failed ? "error"
  : m.request === "foreground" ? "loading"
  : m.request === "offline" ? "offline" : "waiting"
```

`loading={phase(meta()) === "loading"}`. Placeholder data is filtered out before `visible` is set.
One scheduler per window batches measurement in `requestAnimationFrame`, and one shared
`ResizeObserver` watches visible hosts. A virtual list measures only the mounted rows and a small
overscan, never the spacer. The adapter loads only when a foreground region needs it; if the import
fails, the region keeps a plain loading message.

## 6. Acceptance scenarios

Unit tests use `@effect/vitest`, plain `it` for pure reducers and presenters, and `assert`.
Browser checks use the existing Playwright and axe setup.

| Level | Scenario | Checks |
| --- | --- | --- |
| Reducer | One document from two scopes; two boards compared on purpose; 13 tabs; closing a background tab | One tab per document, two list contexts, "Perlu tindakan" kept, drafts intact |
| Browser | Open from a filtered, scrolled list, switch three times, Back, Forward, close, reload | URL, heading, top-bar scope, row anchor, focus, and history order match section 2 |
| Component | Type during a save; offline; failure; conflict; Ctrl+S | An old acknowledgement does not clear new edits; a failed save keeps the tab; Ctrl+S never issues |
| Two pages | Window B changes a document A is editing, with and without the channel | Neither moves the other's tabs; the conflict shows; the server rejects the stale version |
| Browser | Revocation during a slow read; 401; tenant switch; broken storage; Back from bfcache | No old title or amount in the DOM, accessibility tree, storage, or cache; a late response cannot restore it |
| Browser | PT A loaded, PT B slow, A's response arrives last | From the switch on, no PT A string or shape in the DOM, live region, or storage |
| Browser | 390px and 320px, long names, 200% zoom, forced colours | `scrollWidth <= clientWidth`, 44px targets, one current link, keyboard reaches each close button |
| Build | 30 tabs and repeated switches, with a heavy form | One mounted route tree, observers stopped, unsaved buffers kept |

## 7. Open decisions

1. Where the last scope is stored (server preference or `localStorage`).
2. Whether autosave applies to every form.
3. Which list filters may enter a shared URL.
4. Whether a hard tab limit is ever needed, after profiling 1, 12, and 30 tabs on the lowest target
   device.
