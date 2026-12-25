# ADR-0183: Read Import Files with csv-parse and read-excel-file

- Status: Accepted
- Implementation: Implemented
- Implemented in: `071f0749` (2026-12-23)
- Date: 2026-12-23
- Amends: ADR-0115 (decision 2: the uploaded file may be XLSX; decision 3: how a file is read),
  ADR-0116 (decisions 1 and 2: a bank statement may also be semicolon CSV or XLSX)
- Compatible with: ADR-0003, ADR-0075, ADR-0091
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/settlement/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Staging and applying imports: [`./0115-stage-and-apply-csv-imports-in-an-onboarding-module.md`](./0115-stage-and-apply-csv-imports-in-an-onboarding-module.md)
> - Importing bank statements: [`./0116-import-bank-statements-and-record-receipt-withholding.md`](./0116-import-bank-statements-and-record-receipt-withholding.md)
> - RFC 4180, CSV (external): <https://www.rfc-editor.org/rfc/rfc4180>
> - The list separator of Excel (external):
>   <https://support.microsoft.com/en-us/office/import-or-export-text-txt-or-csv-files-5250ac4c-663c-47ce-937b-339e391393ba>
> - csv-parse (external): <https://csv.js.org/parse/>
> - read-excel-file (external): <https://gitlab.com/catamphetamine/read-excel-file>

## Context

ADR-0115 stages CSV with a hand-written, comma-only parser, and ADR-0116 imports bank statements with
another. Both took the comma from RFC 4180. Operators keep their files in Excel, which separates by the
list separator of Windows: a semicolon where the comma is the decimal sign, as in Indonesia, and many operators would rather send the
workbook itself. The owner prefers packages with many users over parsers we maintain.

An XLSX file is a ZIP of XML from outside the company. It can unpack to many times its size, and a
sheet can name row 999,999,999 in a few bytes. `read-excel-file` fills every gap with an empty row,
so that small file exhausts the memory of the process that reads it.

## Decision

1. **CSV is read by `csv-parse`,** strictly: a stray or unclosed quote fails the file, and a row of
   another length is an error of that row. Commas and semicolons are accepted. The header decides
   which one separates, by naming the columns the import knows; the other is plain text in the rows.
2. **XLSX is read by `read-excel-file`,** from the first sheet. A staging request carries exactly one
   of `csv` (text) or `xlsx` (base64), so a workbook is at most about 750 KB under the 1 MiB
   request limit. The checksum of an XLSX batch is that of the file's bytes.
3. **Both give rows of text to the same validation, simulation, and apply.** The mapping revision
   names the columns, not the format, so a record imported from CSV links when it comes as XLSX.
4. **A cell is never guessed at.** A date, a yes/no value, a number in exponent form, and a number
   whose format adds leading zeros are not the text the operator sees. A fraction is read as the
   shortest number that is stored the same, because Excel can write 22.725 as 22.725000000000001. In a column the import reads,
   such a cell is the row error `cell_not_text`; in an ignored column it is not looked at.
5. **Each XLSX file is opened in its own process,** behind the `SpreadsheetReader` port of the foundation. The
   process gets none of the server's environment, 256 MB of heap, and 15 seconds, and at most two run
   at once. Before unpacking it refuses an archive that declares more than 32 MiB, and it returns at
   most 1,000,000 characters. Running out of any limit is `too_large`.
6. **Bank statements use the same two readers.** Their columns do not change (SET-BANK-1). A decimal
   comma is accepted only in semicolon CSV, and thousands separators nowhere, because `1.500` can mean
   two amounts. A workbook may hold real dates in the date column. Its rows are written as the CSV of
   the profile, so one parser judges both, and its checksum is that of this text: saving the workbook
   again without a change is still the same statement.

## Alternatives Considered

- **`xlsx` (SheetJS) from npm.** Rejected: the npm release has unfixed high-severity advisories.
- **`delimiter_auto` of csv-parse.** Rejected: it scores characters, so commas in names can win.
- **Reading XLSX in the API process with size checks only.** Rejected: the unpacked size does not
  bound the rows a sheet can name, and checking the XML first needs a second parser that may disagree.
- **A worker thread.** Rejected: its heap limit does not cover buffers, and some memory failures end
  the whole process.
- **Turning dates and formatted numbers into text.** Rejected: Excel turns codes such as `MAR-1` into
  dates, and a wrong source id creates a duplicate record.

## Consequences

### Positive

- An operator can send what Excel saves, in either format, and errors keep their row and column.
- A hostile or broken workbook fails its own request; the server and other requests go on.

### Negative

- Three more runtime dependencies: `fflate` is direct because the size check must use the same ZIP
  reader as `read-excel-file`, so the two are upgraded together.
- Reading a workbook starts a process, and the API bundle needs `xlsx-child.js` next to it.
- Codes with leading zeros must be stored as text cells.

### Risks

- `read-excel-file` releases often and its author answers most reports alone. The process boundary
  limits what a defect can do to the server; it is not an operating-system sandbox.
- Opening a CSV in a spreadsheet program can already lose leading zeros or turn text into dates before
  the file is saved. The import cannot see that.

## Validation

- `framework/foundation/tabular/tests/csv.test.ts`: separators and damage.
- `erp/modules/onboarding/tests/onboarding.test.ts`: a CSV record linked from
  XLSX, cells that are not text, and requests with both formats or none.
- `erp/runtime/spreadsheet/xlsx-reader.test.ts`: cell rules, damaged and old formats, and workbooks
  that name a far row or column, unpack too large, or hold too much text.
- `erp/modules/settlement/tests/bank-statement.test.ts` and
  `tests/chains/bank-reconciliation.postgres.test.ts`: decimal commas, refused thousands, date cells,
  and a workbook saved twice.
- By hand: a workbook written by ONLYOFFICE. No file saved by Excel itself was available.
