# ADR-0301: Derive the Stages of a Flow From Its Steps, and Split the Rights to Change a Flow

- Status: Accepted
- Implementation: Partial (the mockups; the application comes with the process track)
- Date: 2027-01-01
- Amends: ADR-0251 (where the stages of a flow come from), ADR-0295 (its decision 1, the order of the stages and added pages also
  belong to the flow), ADR-0168 (decision 3, the order of the flows)
- Compatible with: ADR-0103, ADR-0147, ADR-0284, ADR-0296, ADR-0298
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/process-studio.md`, `docs/architecture/design-system.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The stages in the spine: [`./0251-open-the-stages-of-a-flow-inside-the-spine.md`](./0251-open-the-stages-of-a-flow-inside-the-spine.md)
> - What belongs to a flow and not to a version: [`./0295-let-a-tenant-choose-how-a-flow-looks-in-the-menu.md`](./0295-let-a-tenant-choose-how-a-flow-looks-in-the-menu.md)
> - The checks before publishing: [`./0296-check-and-replay-a-flow-before-it-is-published.md`](./0296-check-and-replay-a-flow-before-it-is-published.md)

## Context

"Atur alur" says how a flow runs. The menu shows its stages, which are pages. On 2027-01-01 the owner asked how the two differ,
who divides the work between them, and who decides. Two things had no answer. Nothing said where the stages of a flow made by a
tenant come from: the built-in flows had theirs written by hand. And there was no right to draft, publish, or change the look of
a flow, only rights to read, validate, and run one.

## Decision

1. **A step that a person does names one page where it is done.** The catalog lists the pages that fit each step, because the module
   that owns the step also owns its pages. With one page, nothing is asked. With several, the author chooses. The choice is part of
   the version.
2. **The stages of a flow are derived from those pages,** each page once, in the order of the steps. An approval, a condition, and a
   step of the system give no stage. An approval arrives in "Perlu tindakan".
3. **The stages follow the version in force.** A page that only an older version uses stays while a document still runs in that
   version, so that its work can be reached. A draft changes no menu.
4. **The order of the stages, and pages added to them, belong to the flow,** like its name and icon. An added page is a page that no step
   needs but people of this flow use, such as incoming payments. A derived stage can be moved but not removed. A new stage without a
   chosen place goes where its step stands.
5. **The flows stand in one order for the whole tenant.** The person who may change the look sets it, it applies at once, and it is
   recorded. A newly published flow goes last. A person sees the flows of the role in that order; past seven flows, the flows a
   person pins still come first (ADR-0168).
6. **Rights still decide what a person sees.** A person sees a stage when the role sees the flow and may open the page. The list of stages
   gives no right.
7. **Two checks are added to ADR-0296.** A person step without a page blocks publishing. A role that does a step but may not open its
   page is a warning, because the role can be changed later without a new version.
8. **Three separate rights change a flow,** and a role in the settings gives them:

   | Right                          | Allows                                                                              |
   | ------------------------------ | ----------------------------------------------------------------------------------- |
   | `process.definition.draft`     | Make, change, submit, and withdraw a draft                                          |
   | `process.definition.publish`   | Approve and publish a draft that this person did not change                         |
   | `process.appearance.configure` | Change the name, icon, color, stages, order, and the roles that see a flow, at once |

   None of them opens or changes a document. Reading a flow stays `process.catalog.read`. A person without a right sees the flow and
   who holds the right, and no button that would be refused.

9. **Who decides what:**

   | Question                                     | Who decides                                   |
   | -------------------------------------------- | --------------------------------------------- |
   | Which steps and pages exist                  | The module                                    |
   | Which steps, in which order, on which page   | The person who drafts                         |
   | When a version starts                        | A second person, who publishes                |
   | Name, icon, order of flows and stages, roles | The person who may change the look            |
   | What a role may open and do                  | The person who assigns roles, in the settings |
   | Which flows are pinned, how wide the menu is | Each person                                   |

## Alternatives Considered

- **The author writes the menu.** It can miss a page that a step needs, and it must be kept right by hand for each version.
- **One right for everything.** The person who may change an icon could then also put a version in force.
- **Store the order in a version.** Moving a stage would then need a draft and an approval, against ADR-0295.
- **Let the author choose any page for a step.** The page would open and the step could not be done there.
- **Each person orders the flows.** Two people with one role would then see two menus, which makes help and training harder. Pins
  already serve a person with many flows.

## Consequences

- Each step in the catalog must state its pages before a tenant can use it in a flow.
- A tenant with one person who holds the right to publish cannot publish that person's own draft. It must give the right to a
  second person, as with every approval (ADR-0103).
- The menu can change on the day a version starts. The summary before publishing names the stages it adds and removes.

## Validation

- A flow with two steps on one page has one stage. An approval has none.
- Publishing a version that drops a page keeps its stage until the last document of the older version is finished.
- A person with only one of the three rights is refused the commands of the other two by the server.

## Implementation status

- [x] The mockups `E4-atur-alur` and `E11-pengaturan`
- [ ] The pages of each step in the catalog, and the page of a step in a version
- [ ] The three rights, their check on the server, and the record of each change
- [ ] The application
