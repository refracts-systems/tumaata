# ADR-0294: Lay Out Processes With the JavaScript Rewrite of ELK

- Status: Accepted
- Implementation: Partial (the copy and its tests; the designer comes with the process track)
- Date: 2026-12-31
- Amends: ADR-0179 (decision 6, no layout engine and not this one)
- Compatible with: ADR-0018, ADR-0091, ADR-0179, ADR-0279, ADR-0280
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/process-studio.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Where positions are kept: [`./0179-keep-the-process-layout-outside-the-process-definition.md`](./0179-keep-the-process-layout-outside-the-process-definition.md)
> - Process Studio architecture: [`../architecture/process-studio.md`](../architecture/process-studio.md)
> - The copy: [`../../packages/elkjs/UPSTREAM.md`](../../packages/elkjs/UPSTREAM.md)
> - The same approach for text and loading: [`./0279-use-lingui-for-interface-text-from-the-first-screen.md`](./0279-use-lingui-for-interface-text-from-the-first-screen.md),
>   [`./0280-use-the-solid-wrapper-of-skullet-from-the-first-screen.md`](./0280-use-the-solid-wrapper-of-skullet-from-the-first-screen.md)

## Context

ADR-0179 kept positions outside the process definition and put the layout engine behind one function. It accepted no engine yet, and
refused `steveruizok/elkjs` because it had three commits, no release, and only its author's measurements. It would have compared it later with
upstream `elkjs` and `dagre`.

On 2026-12-31 the owner chose `steveruizok/elkjs`. The fork had not changed since: the same three commits of 2026-12-18 and
no npm release. What is new is that tumaata has now run it.

## Decision

1. **`steveruizok/elkjs` is the layout engine of the process designer.** The comparison with upstream `elkjs` and `dagre` is not
   held first. It is held only if decision 5 asks for it.
2. **A copy of one commit is kept in `packages/elkjs`**, because there is no release to pin. The folder keeps the name `elkjs`, its
   source is unchanged, and the built file is compared with its source in a test. It arrives before its first consumer, as in ADR-0280.
3. **ADR-0179 decision 5 stays: one function calls the engine.** Steps and lines go in, positions come out. No other code imports
   `elkjs`, and no option or type of it leaves that function.
4. **The function runs the engine twice.** The first run gives each step its level. The second gets an empty step wherever a line
   passes a level, and keeps one entry and one exit in the middle of every step. This keeps the main path straight and puts
   branches beside it. The fork ignored the options that ELK has for this.
5. **The engine is replaced if it fails tumaata's flows**, or if a security or license problem stays open. Upstream `elkjs` reads the
   same input, so it is the first replacement. The owner looks at this again when the designer is built.
6. **EPL-2.0 is the license that applies.** The copied files are not changed. A build that holds the engine keeps its notice and the
   address of its source.

## What was tested

On 2026-12-31, with Node, and in Chromium through the mockup E4.

| Question                                                                          | Result                    |
| --------------------------------------------------------------------------------- | ------------------------- |
| Do the fork's own tests pass?                                                     | Yes, 55 of 55             |
| Are order to cash, procure to pay, and record to report laid out without overlap? | Yes                       |
| Does the same flow get the same positions?                                        | Yes                       |
| How long does a flow of seven steps take?                                         | About 0.12 ms for one run |
| How large is it?                                                                  | 219 kB, 65 kB compressed  |
| Does it lay out a flow with a step back?                                          | Yes                       |

Not tested: upstream `elkjs` and `dagre` on the same flows, flows of more than seven steps, Firefox and WebKit, and a real screen of the application.

## Alternatives Considered

- **Upstream `elkjs`.** Released and maintained, with a longer history. The fork's README puts it at 472 kB compressed, about seven times as much.
- **`dagre`.** Not measured. It remains possible behind the same function.
- **A small layout of our own**, as the mockup had for a few hours. It handles only simple flows, and tumaata would own the hard cases.
- **Wait for a release.** Its date is unknown.

## Consequences

### Positive

- The designer and the mockup lay out a flow with the same code.
- A layout is fast enough to run on every edit, without a worker.

### Negative

- About 65 kB more to download, for the designer only.
- tumaata carries a third copy of code that others own, and must look for changes itself.

### Risks

- One person wrote the engine in one day, and its issue tracker is off. A fault may have to be avoided in tumaata's function.
- Some options of ELK are missing or ignored without an error. A test must show the effect of any option that is relied on.
- EPL-2.0 is not a permissive license like Apache-2.0. A changed file of the engine would have to be published. This is a reading of the license, not legal advice.

## Validation

- The tests in `packages/elkjs/test` pass: the three flows, repeated runs, a step back, and the built file.
- Only the layout function of the designer imports `elkjs`.

## Implementation status

- [x] `packages/elkjs`, with its tests in continuous integration
- [x] The mockup E4 lays out its flows with it
- [ ] The layout function of the designer, with the process track
- [ ] The notice in the application's list of licenses, with the first build that holds the engine

## References

Read on 2026-12-31: the source, README, tests, and history of `steveruizok/elkjs`, and the npm registry.
