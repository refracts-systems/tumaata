# ADR-0179: Keep the Process Layout Outside the Process Definition

- Status: Accepted
- Implementation: Not built
- Date: 2026-12-20
- Amends: None
- Compatible with: ADR-0018, ADR-0079, ADR-0091
- Amended by: ADR-0294 (decision 6: the layout engine is chosen)
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/process-studio.md`, `docs/roadmap/process-pack-library.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Process Studio architecture: [`../architecture/process-studio.md`](../architecture/process-studio.md)
> - Process Studio roadmap: [`../roadmap/process-studio.md`](../roadmap/process-studio.md)
> - Process Pack Library roadmap: [`../roadmap/process-pack-library.md`](../roadmap/process-pack-library.md)
> - Typed Process Studio: [`./0018-adopt-typed-process-studio.md`](./0018-adopt-typed-process-studio.md)
> - Process engine deferral: [`./0091-adopt-framework-and-flagship-erp.md`](./0091-adopt-framework-and-flagship-erp.md)

## Context

A proposal of 2026-12-19 recommends `steveruizok/elkjs` as the layout engine of the Process Studio
designer, and asks four questions: that engine, the priority of Process Packs, the role of BPMN, and
the contract between Process IR and the visual graph.

**The contract is unclear.** The architecture says that the IR supports "source diagram layout as
non-semantic presentation data" and has a deterministic checksum. It also says that coordinates
must not become Process IR. It does not say where positions are stored or whether the checksum
covers them. Today neither the IR nor the designer model has positions. The checksum covers the whole
designer model, so a position added to that model would change the checksum of an unchanged process.

**The engine is not ready to adopt.** Checked on 2026-12-20:

| Claim in the proposal                    | What the source shows                                                                                                                                                 |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pure JavaScript, no Java                 | Correct, but the engine is a rewrite, not a port: three commits, all on 2026-12-18                                                                                    |
| Fully compatible with ELK                | The API and JSON format are. Its README says coordinates differ and that spline routing, hyperedge merging, top-down layout, and model-order tie-breakers are missing |
| About 100 times faster, 64 KB compressed | The author's own benchmark. We have not measured it                                                                                                                   |
| Ready to use                             | No npm release and no committed build output. Its `package.json` still points to upstream, and its issue tracker is off                                               |

The upstream package, [`kieler/elkjs`](https://github.com/kieler/elkjs), is published and maintained,
but the fork's README puts it at 472 KB compressed. Both are licensed EPL-2.0 or GPL-3.0-or-later;
tumaata is Apache-2.0.

**The designer is deferred.** ADR-0091 decision 6 allows only defect fixes in this track until
Order-to-Cash and Procure-to-Pay run end to end, and the roadmap puts the designer (0.95) after the
catalog, runtime, fencing, and operations.

## Decision

1. **Layout is a separate record, never part of Process IR.** It is keyed by tenant, definition, and
   definition version, and holds one position per node identifier. It holds no edge routes, sizes, or
   engine options: these are computed for display.
2. **Layout has no effect on meaning.** It is outside the definition checksum, static validation,
   approval, and execution. Moving a node creates no definition version and never changes a released
   one. Permission to edit the layout comes from the Process Studio command that saves it.
3. **A definition is complete without a layout.** A node without a saved position gets a computed one,
   and a position for a node that no longer exists is ignored. Deleting every layout loses no process.
4. **Saved positions win.** Automatic layout runs for nodes without a position or when a person asks
   for it. It never moves a node that a person placed without being asked.
5. **The engine stays behind one function in the designer**: nodes with sizes, and edges, in;
   positions and routes out. Engine types and options do not leave it. Structured editing works
   without it.
6. _Replaced by [ADR-0294](./0294-lay-out-processes-with-the-javascript-elk.md), which chooses `steveruizok/elkjs`._ **No
   layout engine is adopted now, and `steveruizok/elkjs` is not accepted.** A layered algorithm
   of the ELK kind is the preferred approach. The choice is made when designer work resumes. A
   candidate needs a published, exactly pinned release with a maintenance record; a license review;
   correct layouts for tumaata's own process definitions; and a measured bundle size and layout time
   in a production build. Compare upstream `elkjs`, the fork if it then has releases, and `dagre`.

## Answers That Need No New Decision

- **Process Packs are a main component, not an optional one.** The product vision already names them
  as a pillar. They need the catalog, Process IR, and definition storage, not the visual designer, so
  they may be delivered before it. They stay deferred with the process track. A pack still yields an
  editable `DRAFT`: running a pack directly, as the proposal suggests, would skip validation and
  approval and is rejected.
- **BPMN stays an interoperability format** (ADR-0018). No named user needs more.

## Alternatives Considered

- **Positions inside the IR, excluded from the checksum.** One record to load, but every consumer of
  the IR must then know which fields to ignore, and a released definition could no longer be
  immutable as a whole.
- **No saved positions; always compute.** Simplest, and the fallback here. People lose the arrangement
  they made, and a small edit can move the whole diagram.
- **Adopt the fork now behind a spike.** The designer cannot use it yet, and the fork may change or
  stop before it can. A later comparison costs little because decision 5 keeps the engine
  replaceable.
- **Adopt upstream `elkjs` now.** Mature, but a large dependency with no consumer (ADR-0091
  decision 4).

## Consequences

### Positive

- Tidying a diagram never triggers review or a new release.
- The layout engine can be replaced without a data migration.

### Negative

- A second record must be loaded, saved, and copied when a new definition version is created.
- The designer has no automatic layout until the track resumes.

### Risks

- A released process can look different later, because its layout can still be edited. The approval
  record must rest on the definition, not on a picture of it.

## Validation

- Two definitions that differ only in layout have the same checksum and validation result.
- Saving a layout for a released version leaves its release record unchanged.
- A definition with no layout, or with positions for removed nodes, opens and can be edited.

## Implementation status

Not built. Accepted on 2026-12-24 under the owner's delegation of that day. The
designer is deferred with the process track, so the layout record waits for it. `process-studio.md` and
`process-pack-library.md` say what was decided.

One gap is older than this record: the architecture requires stable edge identifiers, but
`ProcessDefinitionEdge` and the designer model have only `from` and `to`. A layout engine needs them
too. Close it when the track resumes.
