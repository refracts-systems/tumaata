import * as Effect from "effect/Effect"
import * as Predicate from "effect/Predicate"

import {
  majorToMinor,
  minorToMajor,
  type SpreadsheetCell,
} from "../../../../framework/foundation/mod.ts"
import { MaxImportRows, type ImportRowError } from "./contract.ts"
import { sha256HexOfText } from "./checksum.ts"
import { ImportFileInvalid } from "./errors.ts"

const MaxSourceIdLength = 200
const MaxCodeLength = 64
const MaxTextLength = 256

export interface StagedRowDraft {
  readonly rowNumber: number
  /** Empty for an invalid row, which is identified by row number in error reports. */
  readonly sourceId: string
  readonly contentHash: string
  /** Empty for an invalid row: unvalidated source values are never stored. */
  readonly fields: Readonly<Record<string, string | null>>
  readonly errors: ReadonlyArray<ImportRowError>
}

export const rowError = (
  field: string | null,
  code: ImportRowError["code"],
  message: string,
): ImportRowError => ({ field, code, message })

export const codeErrors = (column: string, label: string, code: string) => {
  if (code === "") return [rowError(column, "code_blank", `The ${label} is required.`)]

  return code.length > MaxCodeLength
    ? [rowError(column, "code_too_long", `The ${label} is longer than ${MaxCodeLength}.`)]
    : []
}

const AmountPattern = /^\d{1,18}(\.\d{1,2})?$/

/** Two decimals, so `100` and `100.00` are the same content. */
export const normalizedAmount = (value: string) => {
  if (!AmountPattern.test(value)) return undefined

  const minor = majorToMinor(value, 2)
  const major = minor.ok ? minorToMajor(minor.value, 2) : minor

  return major.ok ? major.value : undefined
}

export const optionalTextErrors = (
  column: string,
  label: string,
  cell: (column: string) => string,
) =>
  cell(column).length > MaxTextLength
    ? [rowError(column, "text_too_long", `The ${label} is longer than ${MaxTextLength}.`)]
    : []

export const requiredTextErrors = (
  column: string,
  label: string,
  cell: (column: string) => string,
) =>
  cell(column) === ""
    ? [rowError(column, "text_blank", `The ${label} is required.`)]
    : optionalTextErrors(column, label, cell)

/** The columns of one object kind and how a row of them becomes the owner command's fields. */
export interface FileLayout<Fields extends Readonly<Record<string, string | null>>> {
  /** Besides `source_id`, which every layout has. */
  readonly requiredColumns: ReadonlyArray<string>
  /** Reads trimmed cells; an absent column reads as empty. No fields means at least one error. */
  readonly read: (cell: (column: string) => string) => {
    readonly fields: Fields | undefined
    readonly errors: ReadonlyArray<ImportRowError>
  }
  /** A value that may appear once per file besides the source id, with the error of a repeat. */
  readonly unique?: {
    readonly valueOf: (cell: (column: string) => string) => string
    readonly error: ImportRowError
  }
}

const sourceIdErrors = (sourceId: string) => {
  if (sourceId === "") {
    return [rowError("source_id", "source_id_missing", "The stable source id is required.")]
  }

  return sourceId.length > MaxSourceIdLength
    ? [
        rowError(
          "source_id",
          "source_id_too_long",
          `The source id is longer than ${MaxSourceIdLength}.`,
        ),
      ]
    : []
}

/** The nonblank values that appear more than once. */
const repeated = (values: ReadonlyArray<string>) => {
  const seen = new Set<string>()
  const twice = new Set<string>()

  for (const value of values) {
    if (value !== "") (seen.has(value) ? twice : seen).add(value)
  }

  return twice
}

const malformedRow = rowError(
  null,
  "row_malformed",
  "The row has a different number of columns than the header.",
)

const cellText = (cell: SpreadsheetCell | undefined) => (Predicate.isString(cell) ? cell : "")

const cellNotText = (column: string) =>
  rowError(
    column,
    "cell_not_text",
    "The cell is a date, a yes/no value, or a number shown differently than stored. Store it as text.",
  )

const duplicateSourceId = rowError(
  "source_id",
  "source_id_duplicate",
  "The source id appears more than once in the file.",
)

/**
 * Validates the records of an export, the header first, with the given layout. Columns the layout does not name are ignored and never
 * stored. File-level damage fails the whole file; a bad record becomes a per-record error on its row.
 */
export const readImportFile = Effect.fn("Onboarding.readImportFile")(function* <
  Fields extends Readonly<Record<string, string | null>>,
>(
  tenantId: string,
  records: ReadonlyArray<ReadonlyArray<SpreadsheetCell>>,
  layout: FileLayout<Fields>,
) {
  const invalid = (reason: ImportFileInvalid["reason"], column: string | null = null) =>
    new ImportFileInvalid({ tenantId, reason, column })

  const [header, ...rows] = records

  if (header === undefined || rows.length === 0) return yield* Effect.fail(invalid("empty"))

  if (rows.length > MaxImportRows) return yield* Effect.fail(invalid("too_many_rows"))

  const columns = new Map(
    header.map((name, position) => [cellText(name).trim().toLowerCase(), position]),
  )

  const missing = ["source_id", ...layout.requiredColumns].find((name) => !columns.has(name))

  if (missing !== undefined) return yield* Effect.fail(invalid("missing_column", missing))

  const parsed = rows.map((cells) => {
    const notText = new Set<string>()

    const cell = (name: string) => {
      const position = columns.get(name)
      const value = position === undefined ? "" : cells[position]

      // Only a column that is read is judged: a date in an ignored one is no error.
      if (value !== undefined && !Predicate.isString(value)) notText.add(name)

      return cellText(value).trim()
    }

    const sourceId = cell("source_id")
    const { fields, errors } = layout.read(cell)

    const rowErrors = () => {
      if (cells.length !== header.length) return [malformedRow]

      return notText.size > 0
        ? [...notText].map(cellNotText)
        : [...sourceIdErrors(sourceId), ...errors]
    }

    return {
      cells,
      sourceId,
      unique: layout.unique?.valueOf(cell) ?? "",
      fields,
      errors: rowErrors(),
    }
  })

  const repeatedSourceIds = repeated(parsed.map((row) => row.sourceId))
  const repeatedValues = repeated(parsed.map((row) => row.unique))

  return yield* Effect.forEach(parsed, (row, position) =>
    Effect.gen(function* () {
      const errors = [
        ...row.errors,
        ...(repeatedSourceIds.has(row.sourceId) ? [duplicateSourceId] : []),
        ...(layout.unique !== undefined && repeatedValues.has(row.unique)
          ? [layout.unique.error]
          : []),
      ]

      const fields = errors.length === 0 ? row.fields : undefined

      return {
        rowNumber: position + 1,
        sourceId: fields === undefined ? "" : row.sourceId,
        contentHash: yield* sha256HexOfText(JSON.stringify(fields ?? row.cells)),
        fields: fields ?? {},
        errors,
      } satisfies StagedRowDraft
    }),
  )
})
