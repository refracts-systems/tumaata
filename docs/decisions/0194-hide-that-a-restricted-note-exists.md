# ADR-0194: Hide That a Restricted Note Exists

- Status: Accepted
- Implementation: Implemented
- Implemented in: `0348e9d7` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0134 (decision 4 and owner decision 4: the note indicator)
- Compatible with: ADR-0037
- Supersedes: None
- Superseded by: None
- Changes: extensions/governance/RULES.md

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The amended decision: [`./0134-adopt-a-governance-extension-for-board-decisions-and-restricted-notes.md`](./0134-adopt-a-governance-extension-for-board-decisions-and-restricted-notes.md)
> - Current rule: [`GOV-NOTE-1`](../../extensions/governance/RULES.md)

## Context

ADR-0134 let anyone who may read a subject see that restricted notes point at it, and how many. The later
organisation chart design tells nobody outside a note's list that the note exists. The two could not both
hold, so the governance extension was built without the indicator until the owner chose.

## Decision

The owner decided on 2026-12-24 that a restricted note stays hidden. **For a person who is not on its list,
a restricted note does not exist.** There is no `noteIndicator` and no count. Opening such a note by its id
gives the same answer as an id that was never used, and the attempt is logged as `denied`.

## Alternatives Considered

- **Show that a note exists, without title or author.** Rejected: that a note exists about a person or a
  document can itself disclose something, and what has been seen cannot be taken back.

## Consequences

### Positive

- Nothing about a restricted note reaches people outside its list.

### Negative

- Someone who works on the subject does not learn that there is more to ask about, or whom to ask. A person
  on the list has to tell them.

### Risks

- An indicator built later would disclose notes written under this decision. Mitigation: it needs a new
  decision that says what happens to existing notes.

## Validation

- A person off the list who opens a note gets `RestrictedNoteNotFound`, and the log has `denied`.

## Implementation status

Implemented as of 2026-12-24. The extension already behaves this way
(`tests/chains/governance.postgres.test.ts`).
