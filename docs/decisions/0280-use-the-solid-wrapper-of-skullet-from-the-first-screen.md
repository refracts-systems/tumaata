# ADR-0280: Use the Solid Wrapper of Skullet from the First Screen

- Status: Accepted
- Implementation: Partial (the copy; the boundary comes with the first screen)
- Date: 2026-12-30
- Amends: ADR-0160 (decision 4, where `skullet` comes from), ADR-0163 (decision 7, no shape is kept, and the
  consequence that the adapter uses the vanilla `Reveal`)
- Compatible with: ADR-0072, ADR-0091, ADR-0158, ADR-0159, ADR-0279
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/skeleton.md`, `ARCHITECTURE.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Skeleton architecture: [`../architecture/skeleton.md`](../architecture/skeleton.md)
> - Skullet for loading: [`./0160-adopt-skullet-for-skeleton-loading.md`](./0160-adopt-skullet-for-skeleton-loading.md)
> - Scope and delay: [`./0163-keep-open-tabs-recoverable-and-skeletons-within-scope.md`](./0163-keep-open-tabs-recoverable-and-skeletons-within-scope.md)
> - The same approach for text: [`./0279-use-lingui-for-interface-text-from-the-first-screen.md`](./0279-use-lingui-for-interface-text-from-the-first-screen.md)

## Context

Every mockup draws its loading state with Skullet, and ADR-0160 makes it the rule for the application. The
published version, 0.0.3, has no Solid wrapper, so ADR-0163 planned an adapter on the vanilla `Reveal` until one is
released.

The owner wrote that wrapper, `skullet/solid` for Solid 2, and proposed it upstream in
[lochie/skullet#49](https://github.com/lochie/skullet/pull/49). It is not merged. On 2026-12-30 the owner decided to
handle it as Lingui is handled in ADR-0279, and to build both with the first screens of January 2027.

## Decision

1. **The proposed wrapper is kept in `packages/skullet`** until upstream releases it. The package keeps the name
   `skullet`, so the folder can be deleted without changing an import.
   - It holds the core, the Solid wrapper, and the wrapper's tests at one named commit, with Skullet's MIT license. The
     core's own tests, the React, Vue, and Svelte wrappers, and the site are left out. The tested commit is
     `e5e8c1388e6f9cae7269deae6b2777b1d66797e1`.
   - A fix goes to the proposal first and is copied from there. tumaata adds no behavior of its own.
   - The folder arrives before its first consumer. ADR-0091 decision 4 would wait for it; the owner chose on 2026-12-30 to
     have the copy in place, because the proposal is not merged and the first screen is weeks away.
2. **tumaata's `Skeleton` boundary stays the only importer.** It wraps `skullet/solid`. The contract of features
   does not change.
3. **The boundary passes `loading`, never `data`.** With `data`, Skullet also covers content that is on screen
   while a new value loads. ADR-0160 decision 5 forbids a skeleton for a background refetch.
4. **No shape is kept, not even in memory.** Skullet has one switch, `remember={false}`, which turns off both its
   store in `localStorage` and its use of remembered shapes. The boundary always sets it. A first load therefore
   needs sample data, and a reload takes its shape from what is on screen.
5. **A change of tenant, user, or scope creates the region again**, so nothing of the previous scope remains. The
   boundary does this by a key; Skullet does not know scopes.
6. **The boundary still owns** the 120ms delay, moving focus before a region locks, and one status message for
   several regions.
7. **Skullet loads in a file of its own**, not in the file of the first screen. Until it has arrived, a loading region
   is busy and has its status message, but no bars.
8. **One screen comes first.** The list of situations gets Lingui, then Skullet, because its names already exist in
   both languages. Other screens follow when that one passes its gates.

### When the copy ends

The copy is deleted when an npm release has a Solid wrapper that passes the same tests. **If there is no such release
by 15 February 2027, the owner decides again** between keeping the copy and an adapter of tumaata's own on the vanilla
`Reveal` from npm. Only the `Skeleton` boundary would change.

## What was tested

On 2026-12-30, outside this repository, with Solid 2.0.0, its Vite plugin 3.0.0, and Vite 8.2.2, in Chromium. The
proposal was developed against Solid 2.0.4. The wrapper's tests are of the named commit, run on 2026-12-31. The size is of
`32ebef2`, the first commit that was copied. The other rows are of `4f31e80`, which differs from `32ebef2` in how the
wrapper creates elements and sends its server script.

The named commit adds two changes to `32ebef2`. With `data`, children are created at once, so what they fetch does not wait
for it. A page rendered on a server drops the parts of a skeleton that arrive after hydration. The first does not reach
tumaata's screens, because the boundary passes `loading` and never `data` (decision 3).

| Question                                                                          | Result                            |
| --------------------------------------------------------------------------------- | --------------------------------- |
| Do the wrapper's tests pass on Solid 2.0.0?                                       | Yes, 36 of 36, in Chromium only   |
| Does a first load draw bars from sample data?                                     | Yes                               |
| Can a control in a loading region be reached?                                     | No, the region is `inert`         |
| Does new data without `loading` draw a skeleton?                                  | No                                |
| Is anything written to `localStorage` with `remember={false}`?                    | No                                |
| Is text of the old scope in the first frame after a scope change, with a new key? | No                                |
| Does anything remain after the region is removed?                                 | No                                |
| Is React, Vue, or Svelte installed?                                               | No                                |
| What does it cost to download?                                                    | About 33 kB compressed, see below |

The size was measured with a small application, compressed:

| Application                                                     | Size    |
| --------------------------------------------------------------- | ------- |
| Without Skullet, with the parts of Solid that the wrapper needs | 22.0 kB |
| With Skullet                                                    | 55.2 kB |

An application that uses none of those parts of Solid starts at 13.7 kB, so it grows by about 42 kB. The wrapper itself
adds about 1 kB to the core it is built on. Until 2026-12-30 it also brought Solid's tables of every SVG and MathML
element, 5.5 kB, which `32ebef2` takes out.

About 7 kB of the rest is the code for remembering shapes. `remember={false}` does not save it, because it is decided when
the application runs. That needs a separate entry in the package, which is a change to propose upstream, not one to make in
the copy.

Not tested: WebKit and Firefox on these versions, the 120ms delay, focus, and tumaata's real screens.

## Alternatives Considered

- **An adapter on the vanilla `Reveal` of 0.0.3** (ADR-0163). The published core is about half the size of the
  one in the proposal: 19 kB against 39 kB as built files. It repeats what the wrapper does and tests, and it would
  be replaced later.
- **Wait for the merge.** Its date is unknown, and the screens start in January.
- **Keep shapes in memory** (ADR-0163 decision 7). Skullet offers no way to do that without its store. Sample data
  gives a first shape without holding anything about a user's data.

## Consequences

### Positive

- The application and the mockups draw loading with the same library.
- With no store of shapes, sign-out and a change of permission have nothing to clear.

### Negative

- About 33 kB more to download.
- Every region needs sample data for its first load, and a sample with the wrong number of rows shifts the layout.
- tumaata carries a second copy of code that others own.

### Risks

- The proposal builds on upstream code that is not released, so the release may differ from the copy.

## Validation

- The gates in [`skeleton.md`](../architecture/skeleton.md) pass.
- Deleting `packages/skullet` after the release changes no import.

## Implementation status

- [x] `packages/skullet`, with the wrapper's 36 tests in continuous integration (Chromium)
- [ ] The `Skeleton` boundary, with the list of situations in January 2027, together with ADR-0279
- [ ] The decision of 15 February 2027, if upstream has not released the wrapper

## References

Read on 2026-12-30: the source, tests, and `AGENTS.md` of the proposal's branch, and Skullet 0.0.3 on npm. The
owner supplied the text of the discussion on the pull request. The upstream maintainer wants Solid support, and the three
changes asked for in the review are in the named commit.
