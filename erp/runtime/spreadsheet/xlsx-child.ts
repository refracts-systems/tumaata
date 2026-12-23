// The isolated process that opens one XLSX file. It reads the file from standard input, writes one
// JSON answer to standard output, and imports nothing from the application.
import { buffer } from "node:stream/consumers"

import { unzipSync } from "fflate"
// This entry unpacks with the same fflate function as `unpackedSize`, so both see the same archive.
import { readSheet } from "read-excel-file/universal-single-thread"

const maxUnpackedBytes = 32 * 1024 * 1024
const maxCharacters = 1_000_000

/** Whether the format shows zeros before the number that the stored digits do not have. */
const addsLeadingZeros = (format: string | undefined, digits: string) => {
  const [, zeros = ""] = /(?:^|[^0#?.,+-])(0{2,})/.exec(format ?? "") ?? []
  const [whole = ""] = digits.replace("-", "").split(".")

  return zeros.length > whole.length
}

/** Keeps a number apart from a text cell, with the digits the file has. */
class StoredNumber {
  readonly digits: string

  constructor(digits: string) {
    this.digits = digits
  }
}

type CellContent = string | boolean | Date | StoredNumber | null

type Cell = string | { readonly date: string } | null

const cellDate = (value: Date): Cell => {
  const text = Number.isNaN(value.getTime()) ? "" : value.toISOString()

  return /^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/.test(text) ? { date: text.slice(0, 10) } : null
}

/** Excel writes a fraction with up to 17 digits, so 22.725 can be stored as 22.725000000000001. */
const shortest = (digits: string) => (/^-?\d+\.\d+$/.test(digits) ? String(Number(digits)) : digits)

const cellText = (value: CellContent, format: string | undefined): Cell => {
  if (value === null) return ""

  if (value === true || value === false) return null

  if (value instanceof Date) return cellDate(value)

  if (!(value instanceof StoredNumber)) return value
  const digits = shortest(value.digits)

  return /^-?\d+(?:\.\d+)?$/.test(digits) && !addsLeadingZeros(format, digits) ? digits : null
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

  const rows: Array<ReadonlyArray<Cell>> = []
  let characters = 0

  for (const cells of sheet) {
    const row = cells.map(({ value, format }) => cellText(value, format))

    if (row.every((text) => text === "")) continue
    // Many cells can share one stored text, so the total is counted here and not in the file.
    characters += JSON.stringify(row).length

    if (characters > maxCharacters) return { status: "too_large" }
    rows.push(row)

    if (rows.length === maxRows) break
  }

  return { status: "ok", rows }
}

const file = await buffer(process.stdin)
const result = await answer(file, Number(process.argv[2])).catch(() => ({ status: "unreadable" }))

process.stdout.write(JSON.stringify(result))
