import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { CalendarDate, daysBetween } from "../../../foundation/mod.ts"

/**
 * Why a file is not a statement this reader takes. Nothing of it is used then. The reason never
 * repeats what the file says, because that can be an account number.
 */
export class BankFileUnreadable extends Schema.TaggedError<BankFileUnreadable>()(
  "BankFileUnreadable",
  { line: Schema.Int, reason: Schema.String },
) {}

/** A statement as any bank format says it. Amounts are signed; positive is money in. */
export interface BankFileStatement {
  readonly account: string
  readonly currency: string
  readonly opening: string
  readonly closing: string
  readonly closedOn: string
  readonly lines: ReadonlyArray<{
    readonly bookedOn: string
    readonly description: string
    readonly reference: string | null
    readonly amount: string
  }>
}

type BankFileLine = BankFileStatement["lines"][number]

/** One tag with its value. `line` is where it starts in the file, from 1. */
interface Field {
  readonly tag: string
  readonly value: string
  readonly line: number
}

const refuse = (line: number, reason: string) =>
  Effect.fail(new BankFileUnreadable({ line, reason }))

const tagged = /^:(\d{2}[A-Z]?):(.*)$/

/** The text after the envelope of a message, or null for the end of one. */
const withoutEnvelope = (text: string) => {
  if (text === "-" || text.startsWith("-}")) return null

  const body = text.startsWith("{") ? text.lastIndexOf("{4:") : -1

  return body === -1 ? text : text.slice(body + 3)
}

/** The fields of a file, with null where a message ends. What stands between messages is left out. */
const fieldsOf = (content: string) => {
  const fields: Array<Field | null> = []

  for (const [index, written] of content.replaceAll("\r\n", "\n").split("\n").entries()) {
    const text = withoutEnvelope(written)
    const [, tag, value = ""] = tagged.exec(text ?? "") ?? []
    const last = fields.at(-1) ?? null

    if (text === null) fields.push(null)
    else if (tag !== undefined) fields.push({ tag, value, line: index + 1 })
    else if (last !== null) fields[fields.length - 1] = { ...last, value: `${last.value}\n${text}` }
  }

  return fields.filter((field) => field !== null)
}

/** A message starts at its reference, also where a bank writes no envelope. */
const messagesOf = (content: string) => {
  const messages: Array<Array<Field>> = []

  for (const field of fieldsOf(content)) {
    if (field.tag === "20") messages.push([])

    messages.at(-1)?.push(field)
  }

  return messages
}

/** `YYMMDD`. A statement is never older than this century. */
const dateOf = (written: string) => {
  const date = `20${written.slice(0, 2)}-${written.slice(2, 4)}-${written.slice(4, 6)}`

  return Schema.is(CalendarDate)(date) ? date : undefined
}

/** The entry date has no year: it takes the one that puts it nearest to the value date. */
const entryDateOf = (valueDate: string, monthDay: string | undefined) => {
  if (monthDay === undefined) return valueDate

  const year = Number(valueDate.slice(0, 4))

  return [year - 1, year, year + 1]
    .flatMap((candidate) => {
      const date = `${candidate}-${monthDay.slice(0, 2)}-${monthDay.slice(2, 4)}`

      return Schema.is(CalendarDate)(date) ? [date] : []
    })
    .toSorted(
      (left, right) =>
        Math.abs(daysBetween(valueDate, left)) - Math.abs(daysBetween(valueDate, right)),
    )[0]
}

/**
 * Swift requires the decimal comma. Without one, `1100000` can be rupiah or hundredths of them, and
 * the balances add up either way.
 */
const amountOf = (line: number, written: string, negative: boolean) => {
  if (!written.includes(",")) return refuse(line, "an amount has no decimal comma")

  const [whole = "", decimals = ""] = written.split(",")

  if (decimals.length > 2) return refuse(line, "an amount has more than two decimals")

  const amount = `${whole}.${decimals.padEnd(2, "0")}`

  return Effect.succeed(negative && !/^0+\.00$/.test(amount) ? `-${amount}` : amount)
}

const balancePattern = /^([CD])(\d{6})([A-Z]{3})(\d{1,15}(?:,\d*)?)$/

const balanceOf = Effect.fnUntraced(function* ({ line, value }: Field) {
  const [, mark, day = "", currency = "", written = ""] = balancePattern.exec(value.trim()) ?? []
  const date = dateOf(day)

  if (date === undefined) return yield* refuse(line, "a balance cannot be read")

  return { date, currency, amount: yield* amountOf(line, written, mark === "D") }
})

const linePattern =
  /^(\d{6})(\d{4})?(RC|RD|C|D)[A-Z]?(\d{1,15}(?:,\d*)?)([A-Z][A-Z0-9]{3})(.*?)(?:\/\/(.*))?$/

/** The reference that the owner of the account gave, or else that of the bank. */
const referenceOf = (owner: string, bank: string) =>
  [owner, bank].map((text) => text.trim()).find((text) => text !== "" && text !== "NONREF") ?? null

const words = (text: string) => text.replaceAll(/\s+/g, " ").trim()

const lineOf = Effect.fnUntraced(function* (field: Field, information: Field | undefined) {
  const [first = "", ...details] = field.value.split("\n")
  const match = linePattern.exec(first.trim())

  if (match === null) return yield* refuse(field.line, "a statement line cannot be read")

  const [, day = "", monthDay, mark = "", written = "", code = "", owner = "", bank = ""] = match
  const valueDate = dateOf(day)
  const bookedOn = valueDate === undefined ? undefined : entryDateOf(valueDate, monthDay)

  if (bookedOn === undefined) return yield* refuse(field.line, "a date does not exist")

  return {
    bookedOn,
    // `RC` takes back a credit and `RD` a debit.
    amount: yield* amountOf(field.line, written, mark === "D" || mark === "RC"),
    description:
      [information?.value ?? "", details.join(" "), code].map(words).find((text) => text !== "") ??
      code,
    reference: referenceOf(owner, bank),
  } satisfies BankFileLine
})

type Balance = Effect.Success<ReturnType<typeof balanceOf>>

/** One message: a whole statement, or a part of one that has too many lines for a message. */
interface Part {
  readonly line: number
  readonly account: string
  readonly opening: Balance
  readonly closing: Balance
  readonly continues: boolean
  readonly ends: boolean
  readonly lines: ReadonlyArray<BankFileLine>
}

const partOf = Effect.fnUntraced(function* (fields: ReadonlyArray<Field>) {
  const start = fields[0]?.line ?? 1
  const find = (...tags: ReadonlyArray<string>) => fields.find(({ tag }) => tags.includes(tag))
  const account = find("25", "25P")
  const opening = find("60F", "60M")
  const closing = find("62F", "62M")

  if (account === undefined || opening === undefined || closing === undefined)
    return yield* refuse(start, "a statement misses its account or a balance")

  // In the order of the file, so that a refusal names the first line that is wrong.
  const openingBalance = yield* balanceOf(opening)

  const lines = yield* Effect.forEach(
    fields.entries().filter(([, { tag }]) => tag === "61"),
    ([index, field]) => {
      const next = fields[index + 1]

      return lineOf(field, next?.tag === "86" ? next : undefined)
    },
  )

  return {
    line: start,
    account: account.value.split("\n")[0]!.trim(),
    opening: openingBalance,
    closing: yield* balanceOf(closing),
    continues: opening.tag === "60M",
    ends: closing.tag === "62F",
    lines,
  } satisfies Part
})

const follows = (part: Part, before: Part | undefined) =>
  before !== undefined &&
  !before.ends &&
  before.account === part.account &&
  before.closing.currency === part.opening.currency &&
  before.closing.amount === part.opening.amount

const outOfOrder = "a part of a statement is missing or out of order"

const statementOf = (parts: ReadonlyArray<Part>): BankFileStatement => {
  const [first] = parts
  const last = parts.at(-1)!

  return {
    account: first!.account,
    currency: first!.opening.currency,
    opening: first!.opening.amount,
    closing: last.closing.amount,
    closedOn: last.closing.date,
    lines: parts.flatMap(({ lines }) => lines),
  }
}

/** Puts the parts of each statement together. Each part opens with what the one before it closed at. */
const join = Effect.fnUntraced(function* (parts: ReadonlyArray<Part>) {
  const statements: Array<Array<Part>> = []

  for (const part of parts) {
    const before = statements.at(-1)?.at(-1)

    if (part.opening.currency !== part.closing.currency)
      return yield* refuse(part.line, "the balances are in two currencies")

    if (part.continues ? !follows(part, before) : before?.ends === false)
      return yield* refuse(part.line, outOfOrder)

    if (part.continues) statements.at(-1)?.push(part)
    else statements.push([part])
  }

  const last = parts.at(-1)

  if (last?.ends === false) return yield* refuse(last.line, outOfOrder)

  return statements.map(statementOf)
})

/**
 * Reads MT940, the customer statement of Swift, into statements (ADR-0234). It checks only what the
 * format says; whose account it is and whether the lines add up is for the module that stores them.
 */
export const readMt940 = Effect.fn("BankFile.readMt940")(function* (content: string) {
  const messages = messagesOf(content)

  if (messages.length === 0) return yield* refuse(1, "no MT940 statement")

  return yield* join(yield* Effect.forEach(messages, partOf))
})
