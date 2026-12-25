import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { readMt940 } from "../mod.ts"

const message = (...fields: ReadonlyArray<string>) =>
  ["{1:F01BANKIDJAXXXX0000000000}{2:I940CUSTIDJAXXXXN}{4:", ...fields, "-}"].join("\r\n")

const head = [":20:STMT1", ":25:1230012345678", ":28C:12/1"]

const refusal = (content: string) =>
  Effect.map(Effect.flip(readMt940(content)), ({ line, reason }) => ({ line, reason }))

describe("MT940", () => {
  it.effect("reads the account, the balances, and the lines", () =>
    Effect.gen(function* () {
      const [statement, ...others] = yield* readMt940(
        message(
          ...head,
          ":60F:C261130IDR1000000,00",
          ":61:2612011201C250000,5NTRFINV-7//BANK1",
          "teller 4",
          ":86:TRANSFER DARI",
          "PT MAJU",
          ":61:261202DR50000,NCHGNONREF//BANK2",
          "monthly fee",
          ":61:261202D1,NMSCNONREF",
          ":62F:C261202IDR1199999,50",
          ":64:C261202IDR1199999,50",
          ":86:about the whole statement",
        ),
      )

      assert.lengthOf(others, 0)
      assert.deepStrictEqual(statement, {
        account: "1230012345678",
        currency: "IDR",
        opening: "1000000.00",
        closing: "1199999.50",
        closedOn: "2026-12-02",
        lines: [
          {
            bookedOn: "2026-12-01",
            amount: "250000.50",
            description: "TRANSFER DARI PT MAJU",
            reference: "INV-7",
          },
          {
            bookedOn: "2026-12-02",
            amount: "-50000.00",
            description: "monthly fee",
            reference: "BANK2",
          },
          { bookedOn: "2026-12-02", amount: "-1.00", description: "NMSC", reference: null },
        ],
      })
    }),
  )

  it.effect("takes back a credit as money out and a debit as money in", () =>
    Effect.gen(function* () {
      const [statement] = yield* readMt940(
        message(
          ...head,
          ":60F:D261201IDR5,00",
          ":61:261201RC10,NTRFNONREF",
          ":61:261201RD20,NTRFNONREF",
          ":62F:C261201IDR5,00",
        ),
      )

      assert.strictEqual(statement?.opening, "-5.00")
      assert.deepStrictEqual(
        statement?.lines.map(({ amount }) => amount),
        ["-10.00", "20.00"],
      )
    }),
  )

  it.effect("gives an entry date the year nearest to the value date", () =>
    Effect.gen(function* () {
      const [statement] = yield* readMt940(
        message(
          ...head,
          ":60F:C261231IDR0,",
          ":61:2612310102C1,NTRFNONREF",
          ":61:2701021231C1,NTRFNONREF",
          ":62F:C270102IDR2,",
        ),
      )

      assert.deepStrictEqual(
        statement?.lines.map(({ bookedOn }) => bookedOn),
        ["2027-01-02", "2026-12-31"],
      )
    }),
  )

  it.effect("reads several statements, also without the envelope of Swift", () =>
    Effect.gen(function* () {
      const day = (date: string) => [...head, `:60F:C${date}IDR1,00`, `:62F:C${date}IDR1,00`, "-"]

      const statements = yield* readMt940([...day("261201"), ...day("261202")].join("\n"))

      assert.deepStrictEqual(
        statements.map(({ closedOn, lines }) => [closedOn, lines.length]),
        [
          ["2026-12-01", 0],
          ["2026-12-02", 0],
        ],
      )
    }),
  )

  const firstPart = message(
    ...head,
    ":60F:C261201IDR1,00",
    ":61:261201C2,NTRFNONREF",
    ":62M:C261201IDR3,00",
  )

  const lastPart = (opening: string) =>
    message(...head, `:60M:C261201IDR${opening}`, ":61:261201C4,NTRFNONREF", ":62F:C261201IDR7,00")

  it.effect("joins the parts of a long statement when each opens where the last one closed", () =>
    Effect.gen(function* () {
      const [statement, ...others] = yield* readMt940(`${firstPart}\n${lastPart("3,00")}`)

      assert.lengthOf(others, 0)
      assert.strictEqual(statement?.opening, "1.00")
      assert.strictEqual(statement?.closing, "7.00")
      assert.lengthOf(statement?.lines ?? [], 2)

      const reason = "a part of a statement is missing or out of order"

      for (const broken of [
        firstPart,
        lastPart("3,00"),
        `${firstPart}\n${lastPart("4,00")}`,
        `${firstPart}\n${firstPart}`,
      ])
        assert.strictEqual((yield* refusal(broken)).reason, reason)
    }),
  )

  it.effect("refuses an amount without a decimal comma instead of guessing", () =>
    Effect.gen(function* () {
      // The shape of the example that BRI publishes.
      const file = [
        "{1:BRI}{2:940SI}{4:",
        ":20:20261116022517",
        ":25:042801020365703",
        ":28C:321",
        ":60F:C261116IDR1100000",
        ":61:261116D50000NTRF",
        ":86:GFV844469 0749",
        ":62F:C261116IDR1050000",
        "-}",
      ].join("\n")

      assert.deepStrictEqual(yield* refusal(file), {
        line: 5,
        reason: "an amount has no decimal comma",
      })
    }),
  )

  it.effect("says where a file is not MT940, without repeating it", () =>
    Effect.gen(function* () {
      const balances = [":60F:C261201IDR1,00", ":62F:C261201IDR1,00"]
      const having = (field: string) => message(...head, balances[0]!, field, balances[1]!)

      assert.deepStrictEqual(yield* refusal("date,description\n"), {
        line: 1,
        reason: "no MT940 statement",
      })
      assert.deepStrictEqual(yield* refusal(message(...head, balances[0]!)), {
        line: 2,
        reason: "a statement misses its account or a balance",
      })
      assert.deepStrictEqual(yield* refusal(having(":61:secret 123")), {
        line: 6,
        reason: "a statement line cannot be read",
      })
      assert.deepStrictEqual(yield* refusal(having(":61:261301C1,NTRFNONREF")), {
        line: 6,
        reason: "a date does not exist",
      })
      assert.deepStrictEqual(yield* refusal(having(":61:261201C1,005NTRFNONREF")), {
        line: 6,
        reason: "an amount has more than two decimals",
      })
      assert.deepStrictEqual(
        yield* refusal(message(...head, balances[0]!, ":62F:C261201USD1,00")),
        { line: 2, reason: "the balances are in two currencies" },
      )
    }),
  )
})
