# ADR-0287: Render Stored PDFs With the Same Engine

- Status: Accepted
- Implementation: Partial (the worker still runs only in evaluation)
- Date: 2026-12-31
- Amends: ADR-0110 (decision 3: the renderer), ADR-0122 (what the candidate worker renders), ADR-0235 (decision 11 and the
  risk about fonts)
- Compatible with: ADR-0091, ADR-0153, ADR-0173, ADR-0175, ADR-0237, ADR-0271
- Supersedes: None
- Superseded by: None
- Amended by: None
- Changes: `docs/architecture/document-rendering.md`, `erp/modules/billing/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Engine: [`./0235-design-documents-with-one-wasm-layout-engine.md`](./0235-design-documents-with-one-wasm-layout-engine.md)
> - Rendering gates: [`./0122-stage-invoice-rendering-before-activation.md`](./0122-stage-invoice-rendering-before-activation.md)
> - Rendering architecture: [`../architecture/document-rendering.md`](../architecture/document-rendering.md)

## Context

A company designs its invoice in the browser and prints it there with Typst (ADR-0235). The PDF that the server is to store and
send (ADR-0110) came from another library, `pdfnative`, and from another description: a list of English lines and a table. The
customer would have received an invoice that looks unlike the one on the screen, and every form would have had to be built twice.

No stored PDF exists outside disposable databases, so the renderer can still change without keeping the old one.

## Decision

1. **One engine draws every PDF.** The worker runs the module of ADR-0235. `pdfnative` and the `qr` package are removed.
2. **The page description is the resolved document of that engine**, with the names of its fonts and images. The generic list of
   text, table, and barcode nodes is removed: nothing else read it, and it could say less than a form template.
3. **An invoice is stored in the form it prints in**: the one its print layout names, with the images of that form and the color
   the company had on the day of issue. A company without a form gets the standard one that a new template starts from.
4. **Billing decides the form, not the caller.** Staging builds the page description again from the issued facts and refuses any
   other. What was staged stays as it was, also when the standard form changes later.
5. **Arabic, Japanese, Korean, and Chinese get Noto fonts**, loaded only for a document that uses them. Chinese characters take the
   Japanese shapes when the document has kana, the Korean ones when it has hangul, and otherwise the simplified Chinese ones.
   A character that no font has still refuses the document.
6. **Each document gets a new engine in a process of its own.** No text, font, or image of one tenant is there for the next,
   and the bytes do not depend on what was rendered before.
7. **One render may hold 1,100 parts, 100 pages, and 10 MB of images.** A larger one is refused by name instead of ending in a
   process that runs out of memory. About 1,000 invoice lines fit.
8. **Nothing is switched on.** The worker, the stored PDF, and e-mail attachments still wait for the gates of ADR-0122, and the
   browser goes on printing.

Two faults of the engine showed up here and are repaired, for the browser as well:

- The amount carried from page to page read all rows again on every page. 1,000 lines needed 1.1 GB; they now need 0.4 GB.
- A form with its logo beside the name of the company, or a barcode in a row, could not be drawn at all.

## Alternatives Considered

- **Keep `pdfnative` for documents without a form.** Two engines, two sets of fonts, and two looks for one invoice.
- **Draw the old list of nodes with Typst.** The least change, but the stored invoice would still not be the printed one.
- **Keep one engine running for many documents.** It saves 0.3 seconds each, and shares memory between tenants.
- **Load every font always.** 45 MB more for each document, for scripts that few use.
- **Print from a hidden browser on the server.** The engine needs no browser, and a browser is a larger thing to isolate.

## Consequences

### Positive

- With a form of the company, the stored invoice is the one the designer shows and the browser prints.
- A new form or a repair of the engine reaches the screen, the print, and the stored PDF at once.

### Negative

- A render takes about one second, most of it starting the process and the engine.
- The Chinese, Japanese, and Korean fonts add 45 MB to the installation of the server.
- The worker needs the 8.9 MB module and the fonts beside its code. The production bundle does not copy them yet.

### Risks

- **The browser has no fonts for these scripts yet**, so it refuses to print what the server can. Mitigation: the list of fonts
  and the choice between them live beside the engine. The screens of January load them from there.
- **A Japanese name in Chinese characters only gets the Chinese shapes.** Readable, but not what a Japanese reader expects. The
  language of the receiver can decide it once documents have one beyond Indonesian and English.

## Validation

- The same request gives the same bytes, also after another document was rendered.
- An invoice of 80 lines keeps every line and total once and repeats its header, also with Japanese and Korean names. A reader
  that shares no code with the engine extracts the text.
- An invoice of a company with its own form and logo is staged and rendered in that form, and the standard form is refused for it.
- `pnpm run document:benchmark` measures each invoice in the child process of the worker. On Linux with Node 24:

  | Invoice | Pages | Time | Most memory |
  | --- | --- | --- | --- |
  | 3 lines | 1 | 0.9 s | 268 MB |
  | 80 lines | 3 | 1.2 s | 292 MB |
  | 80 lines, with Arabic, Japanese, Korean, and Chinese names | 3 | 1.2 s | 349 MB |
  | 500 lines | 16 | 2.7 s | 335 MB |
  | 1,000 lines | 31 | 5.6 s | 407 MB |

## Implementation status

Compared with the code on 2026-12-31.

- [x] The renderer, the standard form, the form of the company, the fonts, and the limits (decisions 1 to 7)
- [ ] The run under the 512 MB cgroup and the sandbox of ADR-0122, repeated with this engine
- [ ] The module and the fonts in the production bundle
- [ ] The gates of ADR-0122 (decision 8)
