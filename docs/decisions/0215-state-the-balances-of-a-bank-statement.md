# ADR-0215: State the Balances of a Bank Statement

- Status: Accepted
- Implementation: Implemented
- Implemented in: `b4c113ee` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0184 (decision 5: a CSV or XLSX file could have no balances)
- Compatible with: ADR-0116, ADR-0193
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/settlement/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Settlement rules: [`../../erp/modules/settlement/RULES.md`](../../erp/modules/settlement/RULES.md)

## Context

Nothing shows that a day is missing from the imported statements, or that a line is missing from a file. ADR-0184
decided on balances for this, but gave them only to bank formats such as MT940, which wait for a bank and a
sample file. Until then every statement would go unchecked.

The balances do not need a format. A bank shows them on the statement, next to the lines that the person exports.

## Decision

1. **The person who imports a file may state its balances:** the first and last day, the opening balance of the
   first, and the closing balance of the last. This holds for CSV and XLSX. A bank format will bring its own.
2. **They stay optional.** An export without a balance is still evidence. The report counts such statements
   instead of showing zero.
3. **Balances are for whole days.** A file of a morning has no closing balance of the day. Without this rule, a
   morning file and a full-day file would contradict each other.
4. **A statement that does not add up is refused whole,** as is a line outside its days. The error names the
   computed closing balance, because the difference often points to the missing line.
5. **A gap is shown, not refused,** because files come out of order. A statement is compared with the earlier one
   that reaches furthest, up to its own first day. So a month and its days can both be imported.
6. **The newest statement of the same days replaces the balances of the older ones.** Statements never change, so
   this is how a wrong balance is corrected. The lines of the second import are suspected repeats, as always.
7. **The report shows the last balance of the bank beside the ledger balance of that day.** The two may differ
   for good reason, such as a payment under way. The unmatched lines and payments tell why.
8. **The checksum of a statement covers its balances.** Two quiet days have the same empty file.

## Alternatives

- **Wait for MT940.** The check would start only after a bank and a sample are found, though it needs neither.
- **Require balances.** An export of a card or a wallet often has none, and its lines would stay out.
- **Two extra columns or rows in the CSV.** Every existing file and its checksum would change, for four values
  that the person reads from a screen.
- **Compare each statement with the one imported before it.** A day imported after its month would always
  show a gap.

## Consequences

- A missing day is visible without a person counting days.
- A gap stays in the report until the missing statement comes or the wrong one is replaced. A legal entity that
  starts in the middle of a year has none, because its first statement is compared with nothing.
- Balances that are both wrong by the same amount pass the check of the file. The gap to the day before shows them.
- The import screen cannot state balances yet.

## Validation

`tests/chains/bank-balances.postgres.test.ts`: a file that does not add up, a line on another day, a missing day
that comes later, two quiet days, a day imported after its month, a replaced balance, and the ledger balance.
