# ADR-0234: Read MT940 as Banks Publish It

- Status: Accepted
- Implementation: Implemented
- Implemented in: `03de5678` (2026-12-25)
- Date: 2026-12-25
- Amends: ADR-0184 (decision 1: MT940 no longer waits for a masked sample; decision 8: parts of a statement;
  decision 9: no package)
- Compatible with: ADR-0013, ADR-0116, ADR-0183, ADR-0215
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/settlement/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Statement formats: [`./0184-import-bank-statement-formats-and-find-repeated-lines.md`](./0184-import-bank-statement-formats-and-find-repeated-lines.md)
> - Settlement rules: [`../../erp/modules/settlement/RULES.md`](../../erp/modules/settlement/RULES.md)
> - MT940 at BRI, with an example (external): <https://developers.bri.co.id/en/docs/reconciliation-procedure>
> - MT940 at Nordea (external): <https://www.nordea.com/en/doc/2010-05-31accountstatementservicemt940en.pdf>
> - MT940 at Westpac (external): <https://bankrec.westpac.com.au/docs/statements/mt940>
> - Downloads at Bank Mandiri (external): <https://www.bankmandiri.co.id/en/kopra-report-by-mandiri-id->

## Context

ADR-0184 let MT940 wait for the first user's bank and a masked file. Since then we found what was missing in public.
Nordea describes every field, the decimal comma that is mandatory, and how a long statement is split over messages.
BRI publishes its own layout with an example. Bank Mandiri offers MT940 as a download, without a description.

The example of BRI does not follow the format: its amounts have no decimal comma. `1100000` can be rupiah or
hundredths of them. Opening balance plus lines equals closing balance in both readings, so no check finds the error.

## Decision

1. **The reader follows the published format, and refuses what departs from it.** An amount without a decimal comma is
   refused with that reason. BRI files are therefore refused until a real one shows what its amounts mean.
2. **A person records the number of the bank account first,** with a right of its own,
   `settlement.bank_account.configure`. Whoever imports files should not also be able to change what they are checked
   against. A number is never changed; a new one is added, and the newest counts.
3. **A file is refused when it names another account, several accounts, or a currency that is not the base currency.**
   The refusal says which of these it is, and never a number.
4. **The days of a statement start at its first line.** Nordea's examples date the opening balance on the day before,
   and others on the first day. Taking that date would show a gap between two statements that follow each other. A
   statement without lines covers the day of its closing balance.
5. **The parts of a long statement are joined** when each opens with the balance the one before it closed at. A part
   that is missing or out of order refuses the file.
6. **All statements of a file are stored together or not at all.** Each becomes the text of the CSV profile, as a
   workbook does (ADR-0183), so one parser judges every format, and importing a file again returns what is stored.
7. **The reader is our own.** The format is small, and the rules above are ours whichever package reads the fields. The
   packages on npm that we saw were last released years ago or bring their own date and number libraries.

## Alternatives

- **Keep waiting for a sample.** Mandiri's and BCA's users would convert by hand meanwhile, while the format is known.
- **Read an amount without a comma as whole rupiah.** Probably right for BRI, and a hundredfold error where it is not.
- **Take the account from the file and record it at the first import.** The first file could be the wrong one.

## Consequences

- No file of an Indonesian bank was read yet. The first one shows whether its description lines need a setting
  (ADR-0184, decision 11).
- Text that is not UTF-8 is refused, as in every other format.
- CAMT.053 still waits for a bank that offers it. The way from a neutral statement to a stored one is now built.
- The import screen offers CSV and XLSX only.

## Validation

`framework/modules/integrations/tests/mt940.test.ts`: fields, reversals, an entry date across New Year, parts, the shape
of BRI's example, and each refusal. `tests/chains/bank-files.postgres.test.ts`: the number and its right, each reason to
refuse, a file that is wrong in its second statement, the same file twice, and a line that repeats a CSV.
