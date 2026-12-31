# ADR-0296: Check and Replay a Flow Before It Is Published

- Status: Accepted
- Implementation: Partial (the mockup; the server comes with the process track)
- Date: 2027-01-01
- Amends: None
- Compatible with: ADR-0018, ADR-0091, ADR-0103, ADR-0174, ADR-0179, ADR-0295
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/process-studio.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Nobody approves their own request: [`./0103-adopt-threshold-approvals-with-separation-of-duties.md`](./0103-adopt-threshold-approvals-with-separation-of-duties.md)
> - The same replay for approval policies: [`./0174-narrow-approval-steps-with-resolvers.md`](./0174-narrow-approval-steps-with-resolvers.md)
> - Process Studio architecture: [`../architecture/process-studio.md`](../architecture/process-studio.md)

## Context

An approver of a new version saw a drawing and one line about whether it was valid. The drawing does not say how many documents
will go another way, or that a step depends on one person. On 2027-01-01 the owner chose two additions: a trial of a draft on old
documents, and warnings before publishing. ADR-0174 already requires a replay before an approval policy may narrow its steps.

## Decision

1. **All checks stand in one list with three results:** passed, to be fixed, and to be read. Only "to be fixed" stops a
   submission or a publication. Each item names the step or field and leads to it.
2. **To be fixed:** a step that the start does not reach, a condition without both branches, a path that stops or turns without an end, a
   role without people, and a short word, icon, or list of roles that breaks ADR-0295.
3. **To be read:** a task that only one person can do, a person who holds both the role that creates and the role that approves, and a
   role that works on a step without seeing the flow. ADR-0103 still refuses an approval of one's own document.
4. **A draft can be tried on documents of an earlier period.** The trial follows each document through the version in force and
   through the draft, and shows how many go another way, the change per step and role, and the documents themselves.
5. **A trial changes nothing.** It writes no document, starts no task, and sends no message. It uses the recorded values of that time and
   the pure conditions of the flow.
6. **A trial says what it cannot know.** A human decision counts as an approval, waiting time is not estimated, and a document for which
   a condition was never recorded is counted apart, not guessed.
7. **A trial is not required, but the question before publishing says whether there was one** and what it found. A result belongs to the exact
   content of the draft; after a change it is marked as out of date.
8. **The trial shows only documents that the viewer may open.** The totals cover all of them.

## Alternatives Considered

- **Require a trial.** A new flow has no comparison, and a condition may be new. The approver decides with the facts instead.
- **Run the draft beside the live version for a week.** It shows more but takes a week, and tasks would have to be hidden from people.
- **Guess human decisions from the past.** It looks exact and is not.
- **Block a step that depends on one person.** Many small companies have one finance director.

## Consequences

- A trial needs the values that each condition used, stored with the document or in its history.
- A long period needs a background run with a limit. The limit is chosen when it is built and measured.
- Totals can tell a viewer that documents exist that they may not open. They hold no names and no amounts.

## Implementation status

- [x] The mockup `E4-atur-alur`, which computes its results from sample documents
- [ ] The checks on the server, beyond the reference check of `/process/definitions/validate`
- [ ] The replay of documents
- [ ] The application
