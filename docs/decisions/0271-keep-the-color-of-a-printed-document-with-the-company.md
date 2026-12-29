# ADR-0271: Keep the Color of a Printed Document With the Company

- Status: Accepted
- Implementation: Partial (the backend and the mockups)
- Date: 2026-12-29
- Amends: ADR-0175 (decision 4: the accent color is no longer a setting of a layout), ADR-0235 (what a form is
  checked for before it is published), ADR-0237 (what the look of a simple form holds), ADR-0270 (decision 6: a
  pale color is refused)
- Compatible with: ADR-0109, ADR-0173, ADR-0249
- Supersedes: None
- Superseded by: None
- Amended by: None
- Changes: `docs/architecture/document-rendering.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The closed settings: [`./0175-choose-among-print-layouts-by-closed-rules.md`](./0175-choose-among-print-layouts-by-closed-rules.md)
> - Form templates: [`./0235-design-documents-with-one-wasm-layout-engine.md`](./0235-design-documents-with-one-wasm-layout-engine.md)
> - Simple and advanced: [`./0237-keep-simple-and-advanced-forms-apart.md`](./0237-keep-simple-and-advanced-forms-apart.md)
> - The field for a color: [`./0270-show-an-account-setting-at-its-real-size.md`](./0270-show-an-account-setting-at-its-real-size.md)

## Context

A printed document leaves the company. A customer pays from it and a tax officer reads it. Each form had its own accent
color, and an advanced form could give any text any color. An invoice could be blue and a reminder red, a total could be
printed in light gray, and nothing refused a form whose words cannot be read. The maintainer asked on 2026-12-29 why a
sensitive document can change color at all.

A color of the company on its letterhead is normal and useful. The risk is a color for each form, and color on the values.

## Decision

1. **A legal entity has one color for its printed documents.** Party owns it, because it is a fact of the company. Who may
   configure a legal entity sets it. A form does not choose one.
2. **A form says `accent` where that color goes:** a title, a rule, or a band. The color itself is filled in when the
   document prints. A legal entity without a color prints with the color the form was made with.
3. **An issued document keeps its color.** Each change is a row that is never edited. A document prints with the color its
   legal entity had when the document was issued. A draft prints with the color of now.
4. **A value that must be read exactly is black.** These are amounts, numbers, dates, the amount in words, and every field
   its owner marks `exact`, such as the number of the document and a tax number. A bank account gets the mark when its owner
   releases it as a field.
5. **A form with a word that is too pale is not published.** Every word needs a contrast of 4.5 to 1 with what is behind it.
   A form is checked with the palest color a company may choose, so a later change of color cannot break it.
6. **A color that is too pale is refused** when a company sets it. It needs 4.5 to 1 against white, as a word on paper and as
   a band behind white words. The screen offers the nearest darker tone.

## Alternatives

- **Print in black only.** Safe, but it takes away the letterhead that companies already have.
- **Keep a color for each form, and warn.** The documents of one company then drift apart, one form at a time.
- **Copy the color into each issued document.** It works for new documents only, and each owner of a document would store it.
  The history of the company answers the same question for all of them.
- **Accept a pale color for a large heading** (ADR-0270). A band behind white words uses the same color, and a copy or a fax
  loses it first.

## Consequences

- Versions that were published before this decision stay as they are. They name a color, not `accent`, so they do not follow
  the company. Publishing such a form again checks it.
- The check compares colors. It does not see a photo behind a word, or a shape that lies over one.
- The number of a document no longer stands on the colored band. It stands below it, in black.

## Implementation status

- [x] The check, for simple and advanced forms, and `accent` in a form
- [x] The color of a legal entity, its history, and its API
- [x] Customer invoices and purchase orders print with it
- [x] The mockups `E11-pengaturan`, `E11c-templat-cetak-langsung`, `E16b-meja-kerja-lengkap`, and `PR-7-akun-dan-tampilan`
- [ ] The application, from January 2027
