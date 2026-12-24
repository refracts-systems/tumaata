# Governance Rules

> **Status:** Current rules owned by the Governance extension (ADR-0123). This file wins over ADR text
> for what the extension does now; the ADRs named under each rule record why.
>
> **Does not own:** Approvals of documents and amounts (Approvals), or the number series (Numbering).

Each rule has an identifier that the test enforcing it names as `[ID]`; `tests/architecture/modules.test.ts`
fails when a rule has no such test or a test names an unknown rule.

Why: [ADR-0134](../../docs/decisions/0134-adopt-a-governance-extension-for-board-decisions-and-restricted-notes.md),
[ADR-0136](../../docs/decisions/0136-adopt-per-extension-migration-chains.md),
[ADR-0194](../../docs/decisions/0194-hide-that-a-restricted-note-exists.md).

### `GOV-AUTH-1` Governance capabilities are denied by default

Requesting and withdrawing a decision need `governance.decision.request`, deciding
`governance.decision.decide`, and reading `governance.decision.read`. Writing a note and changing its
list need `governance.note.add`, opening one `governance.note.read`, and the read log
`governance.audit.read`. Every grant is for the whole tenant.

### `GOV-DEC-1` A decision record is fixed when requested and final when closed

A record takes the next gapless `KEP/<fiscal year>/<value>` number of its legal entity. It says what is
requested, why, and what follows either way. Someone who may decide approves or rejects it once; one
decider is enough. The requester may withdraw it before that. The database refuses to change the text,
to change a closed record, and to delete one. A correction is a new record that names a decided record
of the same legal entity. A decision changes no fact of another module.

### `GOV-NOTE-1` Only the people on a note's list open it

The author chooses the list from active members and stays on it. Only someone on the list changes it,
and every stay keeps who added and removed the person, and when. A capability alone never opens a note.
For someone who is not on the list the note does not exist (`RestrictedNoteNotFound`), and nothing tells
them or counts it. Taking someone
off ends their access at once. A note's text cannot be changed or deleted.

### `GOV-READ-1` Every opening is logged, also a refused one

Opening a note or a decision record writes who, which one, when, and `read` or `denied`, also when it is
refused. No other command returns their text; a list shows titles and is not logged. Reading the log
needs its own capability and is logged too. The database refuses to change or delete the log.

### `GOV-MIG-1` The extension owns its migration chain

The extension's tables exist only after its own chain runs, recorded in
`system.extension_migrations_governance`.
