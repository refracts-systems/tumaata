import { type Options, parse } from "csv-parse/sync"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"

/** The lowercase hexadecimal SHA-256 of the bytes. */
export const sha256Hex = (bytes: Uint8Array) =>
  Effect.promise(async () => {
    const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))

    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")
  })

/** The same for the UTF-8 bytes of a text. */
export const sha256HexOfText = (text: string) => sha256Hex(new TextEncoder().encode(text))

/** The text is not CSV. It has no cause: the parser's error carries the content of the record. */
export class CsvMalformed extends Data.TaggedError("CsvMalformed") {}

const read = (text: string, options: Options): Effect.Effect<Array<Array<string>>, CsvMalformed> =>
  Effect.try({
    try: () =>
      parse(text, {
        bom: true,
        // Named, because the parser otherwise expects every line to end like the first.
        record_delimiter: ["\r\n", "\n", "\r"],
        // A row of another length is an error of that row, not of the file.
        relax_column_count: true,
        skip_empty_lines: true,
        ...options,
      }),
    catch: () => new CsvMalformed(),
  })

/** Whether the header, read with this delimiter, names the column that every layout has. */
const separates = (text: string, delimiter: string) =>
  read(text, { delimiter, to: 1 }).pipe(
    Effect.map(([header = []]) => header.some((name) => name.trim().toLowerCase() === "source_id")),
    Effect.orElseSucceed(() => false),
  )

/**
 * Parses RFC 4180 CSV separated by commas, or by semicolons as Excel writes it with Indonesian
 * settings. The header decides which, so the other character is plain text in the rows. An
 * unterminated quote, or a quote inside an unquoted field, fails the file rather than being guessed
 * at. A line that holds only an empty field is blank.
 */
export const parseCsv = Effect.fn("Onboarding.parseCsv")(function* (text: string) {
  const semicolons = !(yield* separates(text, ",")) && (yield* separates(text, ";"))

  const records = yield* read(text, { delimiter: semicolons ? ";" : "," })

  return records.filter((record) => record.length > 1 || record[0] !== "")
})
