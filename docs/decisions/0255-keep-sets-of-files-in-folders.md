# ADR-0255: Keep Sets of Files in Folders

- Status: Accepted
- Implementation: Not built (decided and drawn in the mockups)
- Date: 2026-12-28
- Compatible with: ADR-0177, ADR-0252, ADR-0254
- Amends: None
- Supersedes: None
- Superseded by: None
- Changes: `docs/design/DESIGN.md`, `docs/architecture/design-system.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The folder card on the home screen: [`./0254-open-every-task-down-to-its-document.md`](./0254-open-every-task-down-to-its-document.md)

## Context

A period can only be locked when its set of files is complete: reports, reconciliations, tax returns. In a table the missing
file is one cell among many. The maintainer accepted a folder for each month on 2026-12-28, after trying it in a mockup.

## Decision

1. **A folder stands for a set of files that has to be complete.** It is used for period files, archives, and attachments.
2. **It is not used for work.** Invoices, orders, journals, and queues stay rows, which are faster to scan and compare.
3. **The outside shows the state in words:** "7 dari 9" when files are missing, and "Dikunci" with a lock when the period is
   locked. A missing file is a dashed sheet. The title of the page also names what is missing.
4. **A click shows the contents below the folders,** and each file that is there opens.
5. **"Map" and "Daftar" show the same data.** The choice of the person is remembered. Above 24 folders the list comes first.
6. **A folder takes the color of its flow.** Period files are gray, like the books.

## Alternatives

- **Only a table.** Shorter, but a missing file does not stand out.
- **Folders everywhere.** One folder takes the space of about four rows, so a list of work would no longer fit.
- **Smooth gradients in the cards and the spine.** Tried beside this and not chosen. They compete with the one main card.

## Consequences

- Twelve folders a year fit on one screen. An archive of several years starts as a list.
- Both views need the same keyboard use: one stop for the group, arrows to move, and the contents after it.

## Implementation status

- [x] The mockup: `E19` on the canvas, with the rules in `DS-pop-up`
- [ ] The application
