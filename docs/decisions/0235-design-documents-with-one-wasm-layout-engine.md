# ADR-0235: Design Documents with One WASM Layout Engine

- Status: Accepted
- Implementation: Implemented
- Implemented in: `96309241` (2026-12-25), `cfb75fd5` (2026-12-25),
  `8cc6a404` (2026-12-25)
- Date: 2026-12-25
- Amends: ADR-0173 (decision 3: a layout may name a published form template), ADR-0175 (decision 9:
  the form designer, its technology, and when it ships)
- Compatible with: ADR-0036, ADR-0109, ADR-0122, ADR-0144, ADR-0154, ADR-0186, ADR-0188
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0236, ADR-0237 (decisions 9 and 13: simple and advanced forms), ADR-0271 (what a
  form is checked for),
  ADR-0287 (the server runs the engine, more scripts)
- Changes: `docs/architecture/document-rendering.md`, `docs/document-designer/02-architecture.md`,
  `docs/document-designer/03-engine-decision.md`, `docs/document-designer/05-roadmap.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Rendering architecture: [`../architecture/document-rendering.md`](../architecture/document-rendering.md)
> - Engine comparison and measurements: [`../document-designer/03-engine-decision.md`](../document-designer/03-engine-decision.md)
> - Print layouts: [`./0173-let-tenants-configure-print-layouts.md`](./0173-let-tenants-configure-print-layouts.md)
> - Layout rules: [`./0175-choose-among-print-layouts-by-closed-rules.md`](./0175-choose-among-print-layouts-by-closed-rules.md)
> - Rendering gates: [`./0122-stage-invoice-rendering-before-activation.md`](./0122-stage-invoice-rendering-before-activation.md)

## Context

ADR-0175 decision 9 plans tumaata's own form designer in the style of Adobe LiveCycle Designer. It
requires the layout engine of the renderer, for example as WebAssembly, and leaves the engine and the
kind of application to this decision.

The study of 2026-12-24 compared `pdfnative`, Typst, and an engine of our own with a purchase order of
200 lines. `pdfnative` cannot place a block at a fixed position, which every letterhead needs. Typst can.
Its native and WebAssembly builds gave the same PDF, byte for byte, and passed veraPDF. An engine of our
own would have to write fonts, line breaking, tables, and PDF/A from nothing.

The study planned a desktop application that previews on the server. With the engine in WebAssembly the
preview needs no server, so the reason for a desktop application is gone.

## Decision

### Engine

1. **Typst 0.15.1 lays out form templates**, built from its own crates into one WebAssembly module of
   ours, `framework/platform/document-engine`. We do not use `typst.ts`: its stable release has an older
   Typst without PDF/A in WebAssembly, and it does not say where a node landed on the page.
2. **The module imports nothing.** It has no clock, randomness, files, packages, or network. It sees the
   document, and the fonts and images its host adds.
3. **Tenant text is never Typst source.** The engine runs one fixed program. A template and a document
   become a resolved document in JSON, and the program reads it as data.
4. **The module is committed**, compressed, with the hash of its source. Only a change of the engine
   needs Rust. CI builds it again when its source changes and refuses a module that the source does not
   give.

### Template

5. **A form template is data in a closed format**, version 1:

   | LiveCycle Designer | Form template |
   | --- | --- |
   | Master pages and page sets | Sections with their own paper, and master pages for all, first, later, odd, even, last, or all but the last page |
   | Positioned and flowed subforms, nested | Groups that flow, stand in a row, fill columns, or place children by position and angle |
   | Repeating subforms, tables with overflow header and footer | A group or table that repeats over a list, a repeated header, groups with subtotals, totals, and the amount carried from page to page |
   | Keep together, keep with next, page break | The same |
   | Text with floating fields, captions, paragraph styles | Text runs with fields, labelled fields, named styles |
   | Picture clauses and locale | Closed formats for amounts, numbers, dates, and amounts in words, in Indonesian or English |
   | Image, line, circle, border, fill, barcode | The same, with seven barcode kinds |
   | Data connection and schema | The fields the owner of the document releases |
   | Conditional presence by script | A condition of at most four comparisons |

6. **There is no script, formula, HTML, or CSS.** The only arithmetic is an exact sum of a released
   amount for a group subtotal or a carried amount. Every other figure is a fact of the owner. Fields that
   a person fills in and buttons are not part of a printed document.
7. **An owner releases the fields of its document type** as a versioned contract, with invented sample
   documents. A template that names another field cannot be published.
8. **The owner's status mark, such as DRAFT, prints over every page.** A template cannot remove it.

### Use

9. **A template belongs to a tenant and a document type.** A draft is edited; publishing makes an
   immutable version. Designing and publishing are two capabilities of the owner.
10. **A print layout names a published version.** Selection rules, the version recorded at issue, and
    reprints stay as ADR-0173 and ADR-0175 decide them. There is no second way to choose a template.
11. **The browser prints with this engine**, in place of the browser sheet, when the layout of a document
    names a template. The server checks the format, fields, and references of a template. It runs no
    engine in production: jobs, stored PDFs, and e-mail attachments still wait for the gates of ADR-0122.
12. **A page that hides content does not print.** The engine reports content that is taller than its
    frame, leaves the page, or uses a character no font has. The designer shows these for every sample
    and does not offer to publish while one is left.

### Designer

13. **The designer is a page of the web application without the application shell**, until the new screens
    decide how to reach it. It shows the pages the engine drew and edits the template behind them.
    ADR-0236 decides what else the page holds.
14. **A template can be exported and imported as a file.** An import is a draft and is checked as one.

## Alternatives Considered

- **`pdfnative` with more nodes:** already in the repository, but it cannot place a block or tell where it
  drew one.
- **`typst.ts`:** less to build, but see decision 1. It would also bring a compiler that accepts Typst
  source and a package loader, which we would have to switch off.
- **An engine of our own:** the study found no advantage that pays for fonts and PDF/A.
- **HTML and CSS in the browser:** line and page breaks differ between browsers and releases.
- **A desktop application:** it needs a second sign-in, installers, and updates, and gives nothing a page
  lacks now. A shell around the same page stays possible.
- **Formulas, as in FormCalc:** a template could then print an amount the books do not have.
- **Building the module in every CI job:** three minutes and a Rust toolchain for each change of anything.

## Consequences

### Positive

- The designer shows the page that prints, because the same code draws both.
- A template cannot run code, reach data that was not released, or read another tenant.
- When the gates of ADR-0122 pass, a worker runs the same module.

### Negative

- The first visit to the designer, or the first print with a template, loads about 9 MB and its fonts.
- The repository holds a binary, and each engine change adds another.
- A change of the engine can move a line break. Until PDFs are stored, a reprint is the same only for the
  same engine version.

### Risks

- **Typst changes its interface between releases.** Mitigation: exact versions, and only our program uses
  the language.
- **The fonts cover Latin, Greek, and Cyrillic only.** Mitigation: a missing character is reported and
  never printed as an empty box. Other scripts add a font.

## Validation

- The same request gives the same bytes twice, and in Node and Chromium.
- An order of 200 lines keeps every line once and in order, repeats its header, and carries the right sum.
- Text that looks like Typst source prints as text.
- Content that is cut off, leaves the page, or has no glyph refuses the PDF.
- A template that names an unreleased field is refused by the server.

## Implementation status

Compared with the code on 2026-12-25.

- [x] The engine, its program, and the template format (decisions 1 to 6 and 12)
- [x] The contract of the customer invoice and the purchase order (decision 7)
- [x] Stored templates, publishing, and layouts that name one (decisions 9 and 10)
- [x] Printing an invoice and a purchase order with a template (decision 11). The PDF the browser makes has
  the bytes the engine makes in Node.
- [x] The designer at `/document-designer` (decisions 13 and 14)

After publishing, the designer lets one print layout of a legal entity use the version. Selection rules
and the other settings of a layout still have no screen.
