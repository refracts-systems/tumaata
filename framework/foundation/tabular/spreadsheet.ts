import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

/** The workbook cannot be used. It never says what the file holds. */
export class SpreadsheetRejected extends Schema.TaggedError<SpreadsheetRejected>()(
  "SpreadsheetRejected",
  { reason: Schema.Literals(["unreadable", "too_large"]) },
) {}

/** An XLSX file as base64, so about 750 KB of file fits the API request body. */
export const XlsxBase64 = Schema.String.check(Schema.isMaxLength(1_000_000))

/** The same, decoded to the bytes of the file. */
export const XlsxFile = XlsxBase64.pipe(Schema.decodeTo(Schema.Uint8ArrayFromBase64))

/**
 * The text of a cell, empty for a blank one, or the day a date cell holds. It is `null` where the
 * file does not hold what the operator sees: a date with a time, a yes/no value, a number in
 * exponent form, or a number whose format adds leading zeros.
 */
export type SpreadsheetCell = string | { readonly date: string } | null

/** Reads operator files, so an implementation bounds the memory and time that one may take. */
export interface SpreadsheetReader {
  /** The nonblank rows of the first sheet, at most `maxRows` of them. */
  readonly readFirstSheet: (
    xlsx: Uint8Array,
    maxRows: number,
  ) => Effect.Effect<ReadonlyArray<ReadonlyArray<SpreadsheetCell>>, SpreadsheetRejected>
}

export const SpreadsheetReader = Context.Service<SpreadsheetReader>("tumaata/SpreadsheetReader")
