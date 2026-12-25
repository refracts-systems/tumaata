# ADR-0184: Import Bank Statement Formats and Find Repeated Lines

- Status: Accepted
- Implementation: Partial (repeated lines, balances, and MT940)
- Implemented in: `bd188a69` (2026-12-23), `b4c113ee` (2026-12-24), `03de5678` (2026-12-25)
- Date: 2026-12-23
- Amends: ADR-0116 (decisions 1 and 2: other formats, balances, and repeated lines)
- Compatible with: ADR-0013, ADR-0091, ADR-0183
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0215 (decision 5, a person may state the balances of any file), ADR-0234 (decisions 1, 8, and 9,
  MT940 is read as banks publish it)
- Changes: `erp/modules/settlement/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Importing bank statements: [`./0116-import-bank-statements-and-record-receipt-withholding.md`](./0116-import-bank-statements-and-record-receipt-withholding.md)
> - External standards: [`./0013-version-external-standard-adapters.md`](./0013-version-external-standard-adapters.md)
> - ISO 20022 in tumaata: [`../architecture/reference/erp-standards.md`](../architecture/reference/erp-standards.md)
> - MT940 at BCA (external): <https://ocean.bca.co.id/en/produk/transaksi/klikbca-bisnis>
> - MT940 at Bank Jatim, manual (external): <https://www.bankjatim.co.id/files/ibanking/buku_panduan_corp.pdf>
> - MT940 fields at ING Romania (external): <https://business.ing.ro/ing2/ingdocuments/MT940-MT942-file-formats.pdf>
> - MT940 fields at Westpac (external): <https://bankrec.westpac.com.au/docs/statements/mt940>
> - Swift statement messages, 2027 and 2028 (external):
>   <https://www.redcompasslabs.com/insights/what-now-iso-20022-deadlines-in-2026-onwards/>

## Context

Settlement imports one set of four columns, as CSV or XLSX. Three things are missing.

**Repeated lines are not found.** Only a file with the same content is recognized. An operator who
imports each day and then the whole month stores every line twice, and the second copy stays unmatched
for ever, because statements never change. This happens today with CSV.

**There are no balances.** Nothing shows that a line, or a whole day, is missing from what was imported.

**Bank formats need a conversion by hand.** BCA offers MT940 as a download in KlikBCA Bisnis, a feature
some customers must apply for. The corporate manual of Bank Jatim lists CSV, MT940, MT942, and TXT. We
found no public statement on MT940 for Mandiri, BRI, or BNI, and none on a CAMT.053 download from an
Indonesian bank. Swift plans to end MT940 between banks in 2028 in favor of CAMT.053, the account
statement of ISO 20022. No source we read says that downloads for customers end then.

## Decision

1. **The order is repeated lines, then balances with MT940, then CAMT.053.** Repeated lines need no new
   format and are built first. MT940 starts when a user names a bank and gives a masked sample file.
   CAMT.053 starts when a user's bank offers it.
2. **A repeated line is suspected, never dropped.** Every line of a file is stored as evidence. For each
   booking date and signed amount, the import counts the lines already stored for the bank account that
   are not repeats themselves. That many lines of the new file are suspected: those with the same
   description and reference first, then in file order. So two equal fees on one day in one file are
   both new, and a full-day file after a noon file adds only what came later. Descriptions decide only
   the order, because one bank writes them differently in each format.
3. **A person decides about a suspected line.** The operator confirms the repeat or says it is a separate
   transaction, for one line or for all suspected lines of a statement. Until then the line is listed
   apart and cannot be matched. A confirmed repeat leaves the unmatched list and stays readable. The
   decision is a new record beside the line, with who and when, and can be changed while the line has no
   active match. It uses the capability `settlement.bank_statement.reconcile`.
4. **Imports and these decisions run one at a time per bank account,** under a lock, so two overlapping
   files cannot both count as new.
5. **A statement may carry an opening and a closing balance.** Opening plus lines must equal closing, or
   the file is rejected whole. An opening balance that differs from the closing balance of the statement
   before it is shown in the reconciliation as a gap, not rejected, because files can come out of order.
   CSV, XLSX, and statements already stored have no balance, and the report says so instead of showing
   zero. A statement with balances may have no lines.
6. **MT940 and CAMT.053 are read by adapters in `framework/modules/integrations`** (ADR-0013). Each names
   its standard, message, and version, and returns one neutral statement: account number, currency,
   balances, and lines. Settlement checks that statement and never sees a field of the format.
7. **The file must belong to the bank account.** Settlement records the bank's account number for a legal
   entity and ledger bank account. A bank format is refused if no number is recorded, if the number in
   the file is another one, or if the currency is not the base currency of the legal entity, read through
   Accounting's service. An error never repeats an account number. A file may hold several statements of
   one account, stored together or not at all. A file with several accounts is refused. BCA can
   download several accounts at once but does not say whether they share a file; the sample will show it.
8. **MT940 is mapped without guessing.**
   - `C` and `RD` (a reversed debit) are money in; `D` and `RC` (a reversed credit) are money out.
   - The booking date is the entry date, or the value date if there is none. The entry date has no year:
     it takes the year that puts it nearest to the value date.
   - The description is field `:86:`, else the text of field `:61:`, else the transaction code. A
     description over the 512 characters of `SET-BANK-1` rejects the file until the sample shows that a
     bank needs more.
   - A statement split over messages with intermediate balances (`:60M:`, `:62M:`) is joined. None of the
     bank guides we read describes this, so it needs a sample or the Swift standard before it is built.
9. **The parser package is chosen when it is built, with the owner's approval.** It must be maintained,
   widely used, under a permissive license, and read the sample correctly. The MT940 packages on npm that
   we saw are either years old or new and little known, so none is chosen here. For CAMT.053 the XML
   reader must refuse a DTD and entity expansion.
10. **Each part has one place.** A reader only translates a file into the neutral statement. It writes no
    table, matches nothing, and cannot skip a check.

    | Place                              | Parts                                                                   |
    | ---------------------------------- | ----------------------------------------------------------------------- |
    | Settlement                         | Balances, repeated lines, matching, checksum: the same for every format |
    | Shared foundation                  | Reading CSV and XLSX (ADR-0183)                                         |
    | Adapters shipped with the ERP      | MT940, CAMT.053                                                         |
    | Settings per bank account          | Variants of `:86:`, columns of one bank's CSV                           |
    | An extension, once a user is named | BAI2, NACHA, a format the settings cannot express                       |

    There is no public extension point yet. MT940 sets the boundary, CAMT.053 tests it, and a real user
    justifies opening it.

11. **What can make a money figure wrong is fixed; how a bank writes its file is configured.**
    - Always on, and not replaceable by a setting or an extension: opening balance plus lines equals
      closing balance when a file has balances, the search for repeats, the account and currency check of
      a bank format, the checksum, all or nothing per file, authorization and tenant scope, the audit
      trail and reversible matches, and the limits on file size and XML.
    - Shipped with the ERP: CSV, XLSX, and MT940, and CAMT.053 once a bank offers it.
    - Configured per bank account without a code change: the format, the column mapping of CSV and XLSX,
      the date and decimal format, and the `:86:` profile. A change applies to later imports only. Each
      setting is built when a named user needs it; until then CSV and XLSX keep the one profile of
      `SET-BANK-1`.
    - An extension, only with a named user: BAI2, NACHA, and a format of one bank that the settings cannot
      express.
12. **The scope is statements from a bank to a company: MT940, then CAMT.053.** Statements during the day
    (MT942, CAMT.052) and payment orders (MT101, pain.001, pain.002) also concern companies but are not
    needed now; payment orders need their own decision. Messages between banks (MT103, MT202, pacs.008,
    pacs.009), a connection to the Swift network, and ISO 8583 are out. Documents and screens say "MT940
    and CAMT.053", not "supports SWIFT MT and ISO 20022", which promises more.

## Alternatives Considered

- **CAMT.053 first:** rejected. It is the longer-lived format, but we know of no Indonesian bank whose
  customers can download it today.
- **A unique key on date, amount, and description:** rejected. Two equal fees on one day are real, and the
  same transaction has another description in another format.
- **Reject a file that overlaps an earlier one:** rejected. A monthly file after daily ones is normal, and
  it may hold a line the daily files missed.
- **Drop repeated lines on import:** rejected. A wrong guess would hide real money without a trace.
- **Ship BAI2 and NACHA, or support ISO 8583:** rejected. The first two are mainly used in the United
  States and wait for a named user; ISO 8583 is for card terminals.
- **A plugin system for formats now:** rejected. With one format built, its shape would be a guess.

## Consequences

### Positive

- Overlapping files become safe, in every format, and a missing day becomes visible.
- An MT940 file cannot be imported into the wrong bank account.

### Negative

- Operators must decide about suspected lines, and record account numbers before using a bank format.
- A separate transaction with the same date and amount as an earlier one is suspected too.

### Risks

- A bank that books one transaction under two dates in two files is not caught.
- MT940 differs between banks. A second bank needs its own sample.
- The first import compares with statements stored before this decision, but repeats among those are not
  marked.

## Validation

- Repeated lines: daily then monthly files, a noon file then the full day, two equal fees on one day, one
  day as CSV and as MT940, a repeat of a matched line, a decision changed, and two overlapping imports at
  the same time.
- Balances: a file that does not add up, a gap, files out of order, and a statement without lines.
- MT940: the masked sample, reversals, an entry date across New Year, a missing `:86:`, another account,
  another currency, and several accounts.

## Implementation status

Partly built as of 2026-12-23, compared with the code on that date. Current behavior is in the
[settlement rules](../../erp/modules/settlement/RULES.md) (`SET-BANK-4`).

- [x] Suspected repeats, decisions, and the lock per bank account, over HTTP (decisions 2 to 4)
- [ ] The same in the bank reconciliation screen, which does not show suspected lines yet (decision 3)
- [x] Opening and closing balances (decision 5), stated by the person who imports the file
      ([ADR-0215](./0215-state-the-balances-of-a-bank-statement.md)); a bank format will bring its own
- [x] MT940 adapter, with the recorded account number and currency check (decisions 6 to 9,
      [ADR-0234](./0234-read-mt940-as-banks-publish-it.md)); no file of a user's bank was read yet
- [ ] CAMT.053 adapter, once a user's bank offers it (decisions 6, 7, and 9)
- [ ] Settings per bank account, each when a named user needs it (decision 11)

Known limit: changing a confirmed repeat to a separate transaction does not look again at files imported in
between. Such a file can hold the same transaction as a new line, which then counts twice.

Known limit: a bank account in a foreign currency. Decision 7 refuses its MT940 or CAMT.053 file. A CSV or
XLSX file names no currency, so today such a file is accepted and its amounts are taken as base currency.
Settlement stores no currency on payments, lines, or matches, and multi-currency posting is open (D6 in the
[parity plan](../proposals/erp-module-parity-plan.md)). No solution is decided. Review this
when the first pilot user has such an account.

Open question: files that are not UTF-8, such as GBK or GB18030 from a Chinese bank or a Chinese Windows.
No encoding but UTF-8 is supported, and text that was not UTF-8 is refused (`SET-BANK-1`). XLSX names its own encoding and is not affected. We found no bank document
that states the encoding of an MT940 file. Review this with the first sample. The proposal to
discuss is a setting per bank account beside those of decision 11, never a guess from the bytes.

## Related Documents

- [ADR-0183](./0183-read-import-files-with-csv-parse-and-read-excel-file.md)
