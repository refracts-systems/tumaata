import * as Effect from "effect/Effect"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  formatSignedMinor,
  requireSignedMajorToMinor,
  parseCsv,
  sha256Hex,
  type SpreadsheetCell,
} from "../../../../framework/foundation/mod.ts"
import { InvalidBankStatement } from "./errors.ts"

/**
 * The one bank statement profile settlement imports. The profile is SET-BANK-1 in `RULES.md`; this
 * file enforces it. Rows count records, the header being row 1.
 */
export const bankStatementHeader = ["date", "description", "reference", "amount"] as const

const maxBankStatementLines = 5000

export type ParsedBankLine = {
  readonly lineNumber: number
  readonly bookingDate: string
  readonly description: string
  readonly reference: string | null
  readonly amount: string
}

const amountPattern = /^-?\d{1,18}(\.\d{1,2})?$/

const isHeader = (names: ReadonlyArray<string>) =>
  names.length === bankStatementHeader.length &&
  names.every((name, index) => name.trim() === bankStatementHeader[index])

/** The amount as written, in minor units, or why it is not one. */
const parseAmount = (written: string, decimalComma: boolean) => {
  const amount = decimalComma ? written.replace(",", ".") : written

  if (!amountPattern.test(amount)) {
    return Effect.fail("amount must be a signed decimal with at most two decimals")
  }

  const minor = requireSignedMajorToMinor(amount, 2)

  return minor === 0n ? Effect.fail("amount must not be zero") : Effect.succeed(minor)
}

/** The days that the stated balances of a statement cover. */
interface StatementPeriod {
  readonly from: string
  readonly to: string
}

const outside = (day: string, period: StatementPeriod | undefined) =>
  period !== undefined && (day < period.from || day > period.to)

const parseRow = (
  fields: ReadonlyArray<string>,
  lineNumber: number,
  decimalComma: boolean,
  period: StatementPeriod | undefined,
) =>
  Effect.gen(function* () {
    // The header is row 1, so the first statement line is row 2.
    const reject = (reason: string) =>
      Effect.fail(new InvalidBankStatement({ row: lineNumber + 1, reason }))

    if (fields.length !== bankStatementHeader.length)
      return yield* reject(`expected ${bankStatementHeader.length} fields`)

    // What a decoder leaves for bytes that are not UTF-8. A stored line could not be corrected.
    if (fields.some((field) => field.includes("\uFFFD")))
      return yield* reject("text is damaged; save the file as UTF-8 or XLSX")

    const [date = "", description = "", reference = "", written = ""] = fields.map((field) =>
      field.trim(),
    )

    if (!Schema.is(CalendarDate)(date)) return yield* reject("date must be YYYY-MM-DD")

    if (outside(date, period)) return yield* reject("date is outside the days of the balances")

    if (description === "" || description.length > 512)
      return yield* reject("description is required, at most 512 characters")

    if (reference.length > 128) return yield* reject("reference is at most 128 characters")

    const minor = yield* parseAmount(written, decimalComma).pipe(Effect.catch(reject))

    return {
      lineNumber,
      bookingDate: date,
      description,
      reference: reference === "" ? null : reference,
      amount: formatSignedMinor(minor, 2),
    } satisfies ParsedBankLine
  })

/**
 * Parses statement text into lines, or fails with the first row that breaks the profile. Only a
 * statement with balances, and so with a period, may have no lines.
 */
export const parseBankStatement = (content: string, period?: StatementPeriod) =>
  Effect.gen(function* () {
    const reject = (row: number, reason: string) =>
      Effect.fail(new InvalidBankStatement({ row, reason }))

    const { records, separator } = yield* parseCsv(content, isHeader).pipe(
      Effect.catchTag("CsvMalformed", ({ record }) =>
        reject(record, "quotes must wrap whole fields and be closed"),
      ),
    )

    const [header = [], ...rows] = records

    if (!isHeader(header))
      return yield* reject(1, `the header must be ${bankStatementHeader.join(",")}`)

    if (rows.length === 0 && period === undefined) return yield* reject(1, "no statement lines")

    if (rows.length > maxBankStatementLines)
      return yield* reject(
        maxBankStatementLines + 2,
        `a statement has at most ${maxBankStatementLines} lines`,
      )

    return yield* Effect.forEach(rows, (fields, index) =>
      parseRow(fields, index + 1, separator === ";", period),
    )
  })

/** The most rows a workbook is read for: the header, a full statement, and one that is too many. */
export const maxBankStatementRows = maxBankStatementLines + 2

/**
 * Writes the rows of a workbook as the CSV text of the profile, so that one parser judges both and
 * saving the workbook again without a change is the same statement.
 */
export const bankStatementFromRows = (rows: ReadonlyArray<ReadonlyArray<SpreadsheetCell>>) =>
  Effect.forEach(rows, (cells, index) => {
    const width = cells.findLastIndex((cell) => cell !== "") + 1

    return Effect.forEach(
      cells.slice(0, Math.max(width, bankStatementHeader.length)),
      (cell, column) => {
        if (Predicate.isString(cell)) return Effect.succeed(cell)

        return cell !== null && bankStatementHeader[column] === "date"
          ? Effect.succeed(cell.date)
          : Effect.fail(
              new InvalidBankStatement({
                row: index + 1,
                reason: `the ${bankStatementHeader[column] ?? "extra"} cell does not hold what it shows; store it as text`,
              }),
            )
      },
    ).pipe(
      Effect.map((fields) => fields.map((field) => `"${field.replaceAll('"', '""')}"`).join(",")),
    )
  }).pipe(Effect.map((lines) => lines.join("\n")))

/**
 * The SHA-256 checksum of the statement text and its balances: the identity SET-BANK-2 imports a
 * statement by. Two quiet days have the same empty text, and only their balances tell them apart.
 */
export const bankStatementChecksum = (
  content: string,
  balances?: StatementPeriod & { readonly opening: string; readonly closing: string },
) =>
  sha256Hex(
    balances === undefined
      ? content
      : [content, balances.from, balances.to, balances.opening, balances.closing].join("\n"),
  ).pipe(Effect.catchTag("DocumentHashFailure", Effect.die))

/**
 * The Alchemy instance key of a statement: the four values that make an import unique (SET-BANK-2).
 * None changes after the import. It is not the row id, which stays a UUIDv7.
 */
export const bankStatementInstanceKey = (identity: {
  readonly tenantId: string
  readonly legalEntityId: string
  readonly bankAccountId: string
  readonly checksum: string
}) =>
  [identity.tenantId, identity.legalEntityId, identity.bankAccountId, identity.checksum].join("/")
