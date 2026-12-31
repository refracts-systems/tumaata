# ADR-0298: Keep the Diagram Beside the Work on a Flow

- Status: Accepted
- Implementation: Partial (the mockup; the application comes with the process track)
- Date: 2027-01-01
- Amends: None
- Compatible with: ADR-0177, ADR-0179, ADR-0294, ADR-0295, ADR-0296, ADR-0297
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/process-studio.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The page of a flow and its checks: [`./0296-check-and-replay-a-flow-before-it-is-published.md`](./0296-check-and-replay-a-flow-before-it-is-published.md)
> - Rules that must always hold: [`./0297-search-a-flow-for-documents-that-escape-its-rules.md`](./0297-search-a-flow-for-documents-that-escape-its-rules.md)

## Context

The page of one flow grew by a section with each idea: checks, rules, a trial, versions, the diagram, and its look in the menu, one
below the other. On 2027-01-01 the owner called the order chaotic and asked for three shapes to try. Each held the same content and
was measured in a browser at 1440 by 900 on one draft:

| Shape                                   | Diagram starts at | Page height | Change a step         | Test the draft       | Publish  |
| --------------------------------------- | ----------------- | ----------- | --------------------- | -------------------- | -------- |
| Before, all in one column               | 1746 px           | 3666 px     | 1 click, 1188 px down | 1 click, 503 px down | 2 clicks |
| 1. Diagram left, tabs in a panel        | 382 px            | 1491 px     | 1 click               | 2 clicks             | 2 clicks |
| 2. One tab for each subject             | 452 px            | 1561 px     | 1 click               | 2 clicks             | 2 clicks |
| 3. Guided: design, check, test, publish | 468 px            | 1639 px     | 1 click               | 2 clicks             | 3 clicks |

This measures the layout. No person has tried the shapes yet. The owner chose shape 1 with the publish summary of shape 3.

## Decision

1. **The diagram stays on the left, and one panel on the right holds everything else** in four tabs: Langkah, Pemeriksaan, Uji, and
   Tampilan. Checks and trials speak about steps, so both must be visible together.
2. **Choosing a step in the diagram opens Langkah.** A button that repairs a problem opens the tab where the repair is made and puts the
   focus there.
3. **The tab Pemeriksaan shows how many problems are left,** red when they block publishing. Uji exists only on a version that is
   not published.
4. **Publishing and asking for approval first show one summary:** what changed, the checks, the trial, and who approves. Each line
   opens its source. A trial that was not run is a warning and does not block.
5. **A list that needs width opens over the page.** The roles that see a flow are chosen there, because the panel is 420 px wide.
6. **Below 1100 px the panel stands under the diagram.**
7. **The version is chosen beside the name of the flow,** in the label that says which version is shown ("v3 berlaku"). A version
   contains the diagram and all four tabs, so it cannot be one of the tabs. The same list holds the discarded draft.

## Alternatives Considered

- **One tab for each subject across the page.** Tables get more room, but the diagram disappears while a problem about it is read.
- **A guided path of four stages.** It suits a first draft. It adds a click for each publish and has no place for the checks of a
  published version. Its last stage, the summary, was kept.

## Consequences

- Closing a gap and running a trial take one more click than before, because their tab is opened first.
- The table of a trial is stacked in the narrow panel.
- A new idea for this page must fit one of the four tabs, or replace something.

## Implementation status

- [x] The mockup `E4-atur-alur`
- [ ] The application
