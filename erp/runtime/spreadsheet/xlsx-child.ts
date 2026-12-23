// The isolated process that opens one XLSX file. It reads the file from standard input, writes one
// JSON answer to standard output, and imports nothing from the application.
import { buffer } from "node:stream/consumers"

import { unzipSync } from "fflate"
// This entry unpacks with the same fflate function as `unpackedSize`, so both see the same archive.
import { readSheet } from "read-excel-file/universal-single-thread"

const maxUnpackedBytes = 32 * 1024 * 1024
const maxCharacters = 1_000_000

/** A run of zeros before the decimal point shows zeros that the stored number does not have. */
const addsLeadingZeros = (format: string | undefined) =>
  format !== undefined && /(?:^|[^0#?.,+-])0{2,}/.test(format)

/** Keeps a number apart from a text cell, with the digits exactly as the file has them. */
class StoredNumber {
  readonly digits: string

  constructor(digits: string) {
    this.digits = digits
  }
}

type CellContent = string | boolean | Date | StoredNumber | null

const cellText = (value: CellContent, format: string | undefined): string | null => {
  if (value === null) return ""

  if (value === true || value === false || value instanceof Date) return null

  if (!(value instanceof StoredNumber)) return value

  return /^-?\d+(?:\.\d+)?$/.test(value.digits) && !addsLeadingZeros(format) ? value.digits : null
}

/** The unpacked size the archive declares. Unpacking never writes more than that. */
const unpackedSize = (file: Uint8Array) => {
  let total = 0

  unzipSync(file, {
    filter: (entry) => {
      total += entry.originalSize

      return false
    },
  })

  return total
}

const answer = async (file: Uint8Array, maxRows: number) => {
  if (unpackedSize(file) > maxUnpackedBytes) return { status: "too_large" }

  const sheet = await readSheet(file, {
    detailed: true,
    parseNumber: (digits) => new StoredNumber(digits),
  })

  const rows: Array<ReadonlyArray<string | null>> = []
  let characters = 0

  for (const cells of sheet) {
    const row = cells.map(({ value, format }) => cellText(value, format))

    if (row.every((text) => text === "")) continue
    // Many cells can share one stored text, so the total is counted here and not in the file.
    characters += row.reduce((sum, text) => sum + (text?.length ?? 0) + 1, 0)

    if (characters > maxCharacters) return { status: "too_large" }
    rows.push(row)

    if (rows.length === maxRows) break
  }

  return { status: "ok", rows }
}

const file = await buffer(process.stdin)
const result = await answer(file, Number(process.argv[2])).catch(() => ({ status: "unreadable" }))

process.stdout.write(JSON.stringify(result))
