# ADR-0237: Keep Simple and Advanced Forms Apart

- Status: Accepted
- Implementation: Implemented
- Implemented in: `514cdae5` (2026-12-25)
- Date: 2026-12-25
- Amends: ADR-0175 (decision 4: where the closed settings of a designed document live), ADR-0235
  (decision 9: what a draft holds; decision 13: which screen edits it), ADR-0236 (decision 10: when the
  workbench look is set)
- Compatible with: ADR-0109, ADR-0144, ADR-0173, ADR-0186
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0271 (what the look of a simple form holds)
- Changes: `docs/architecture/document-rendering.md`, `docs/design/tumaata/README.md`,
  `docs/document-designer/05-roadmap.md`, `erp/modules/billing/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Layout rules and closed settings: [`./0175-choose-among-print-layouts-by-closed-rules.md`](./0175-choose-among-print-layouts-by-closed-rules.md)
> - Engine and template format: [`./0235-design-documents-with-one-wasm-layout-engine.md`](./0235-design-documents-with-one-wasm-layout-engine.md)
> - The workbench: [`./0236-give-the-form-designer-a-full-workbench.md`](./0236-give-the-form-designer-a-full-workbench.md)
> - Mockups: `E11c-templat-cetak-langsung` and `E16b-meja-kerja-lengkap` in [`../design/tumaata/README.md`](../design/tumaata/README.md)

## Context

Two mockups draw how a tenant changes a printed document. E11c is for anybody: a person clicks a block on
the sheet and picks from closed choices. E16b is for a specialist: a workbench with free positions,
master pages, and dozens of settings. ADR-0236 built only the second, so a shop that wants its logo on an
invoice met a workbench.

Editing one form on both screens does not work. A free form has parts the closed choices cannot show, so
the simple screen would hide them or lose them. The maintainer asked on 2026-12-25 for two levels that
cannot edit each other, with one way across, from simple to advanced, that takes the simple arrangement
as its skeleton.

## Decision

1. **A form has a level, simple or advanced, fixed when it is made.** The service refuses a draft of the
   other level, and so does a trigger in the database.
2. **A simple form is data of its own kind**: closed settings for paper, look, logo, texts, facts, columns,
   amounts, footer columns, and a page of terms. It has no position, no condition, and no name of a part. It
   says which released fields print, in which order, and under which name.
3. **The owner of a document type releases a frame**: where its fields stand, which facts and columns it
   offers, and which it prints at first. A tenant arranges within the frame. The standard form of a document
   type is the same frame with no change, so there is one description of it.
4. **A simple form builds a template.** Publishing checks and keeps that template, so layouts, printing, and
   reprints work as before and never ask for the level.
5. **There is one way across: a new advanced form.** Its draft is the template the simple form builds. It
   records the simple form and the revision it started from, and says so on its screen and in the list. The
   simple form stays as it was.
6. **Neither follows the other afterwards.** A later change of the simple form does not reach the advanced
   one, and an advanced form never becomes simple.
7. **Each level has its own screen.** A simple form is set on its page: a person chooses a block and its
   tools open under it, and drags facts and columns, or moves them with the arrow keys. What does not print
   stands pale in its place. The advanced form opens on the workbench of ADR-0236, which alone has the
   workbench look.
8. **A new form starts simple.** Advanced is the second choice. It starts from a simple form, from the
   standard form, or from a file.
9. **The closed settings of ADR-0175 decision 4 that concern the look live in the form**, once a document
   type releases one. A print layout keeps its name, its rule, its channel, and the version of the form it
   names. A document type without forms keeps the settings of its layout.
10. **Columns that do not fit the paper are refused at once**, with the millimetres that are missing. The
    one column without a width takes what is left and keeps at least 30 mm.

## Alternatives Considered

- **One form with two screens:** the simple screen would have to hide or drop what it cannot show.
- **Turn the form itself advanced:** the simple form would be gone after one curious click, and the layouts
  that name it would change hands.
- **Let the advanced form follow its simple one:** a merge of a free arrangement with changed settings has
  no right answer.
- **Back to simple when nothing was changed:** true only until the first change, and one more rule to learn.
- **A simple form stored as a template with a mark:** each save would have to prove that the template still
  is one the settings can make.

## Consequences

### Positive

- Most tenants never see the workbench.
- The specialist starts from the company's own arrangement and not from an empty page.
- A better frame of an owner reaches simple forms with their next version.

### Negative

- After the step to advanced, a change of the company's logo or terms has to be made in both forms.
- The owner of a document type keeps a frame as well as its fields.

### Risks

- **Tenants go to advanced for one missing choice.** Mitigation: such a choice is a reason to widen the
  closed settings. The list below names the ones that are known.

## Validation

- Tests build a simple form with every setting far from its start, for each document type and sample, and
  the engine prints each without losing content.
- A test with a database covers both refusals, the origin, and that neither level follows the other.
- The browser test sets a title and moves a column, goes on to the workbench, finds the arrangement there,
  and finds no way back. It scans both screens for accessibility.

## Implementation status

Compared with the code on 2026-12-25.

- [x] Decisions 1 to 10 for the customer invoice and the purchase order
- [ ] Receipt rolls, both languages on one page, copies, QR codes, conditional notes, and grouped lines have
      no closed setting yet. An advanced form has them.
