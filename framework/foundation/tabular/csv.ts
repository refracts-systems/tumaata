import { CsvError, type Options, parse } from "csv-parse/sync"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"

/** The text is not CSV. It has no cause: the parser's error carries the content of the record. */
export class CsvMalformed extends Data.TaggedError("CsvMalformed")<{
  /** The damaged record, the header being 1. */
  readonly record: number
}> {}

const read = (text: string, options: Options): Effect.Effect<Array<Array<string>>, CsvMalformed> =>
  Effect.try({
    try: () =>
      parse(text, {
        bom: true,
        // Named, because the parser otherwise expects every line to end like the first.
        record_delimiter: ["\r\n", "\n", "\r"],
        // The caller judges a row of another length.
        relax_column_count: true,
        skip_empty_lines: true,
        ...options,
      }),
    catch: (cause) =>
      new CsvMalformed({ record: cause instanceof CsvError ? Number(cause["records"]) + 1 : 1 }),
  })

/**
 * Parses RFC 4180 CSV separated by commas, or by semicolons as Excel writes it where the comma is
 * the decimal sign. The separator is the one that gives a header the caller knows, so the other
 * character is plain text in the rows. An unterminated quote, or a quote inside an unquoted field,
 * fails the file rather than being guessed at. A line that holds only an empty field is blank.
 */
export const parseCsv = Effect.fn("Tabular.parseCsv")(function* (
  text: string,
  isHeader: (names: ReadonlyArray<string>) => boolean,
) {
  const separates = (delimiter: string) =>
    read(text, { delimiter, to: 1 }).pipe(
      Effect.map(([header = []]) => isHeader(header)),
      Effect.orElseSucceed(() => false),
    )

  const semicolons = !(yield* separates(",")) && (yield* separates(";"))
  const records = yield* read(text, { delimiter: semicolons ? ";" : "," })

  return {
    separator: semicolons ? (";" as const) : ("," as const),
    records: records.filter((record) => record.length > 1 || record[0] !== ""),
  }
})
