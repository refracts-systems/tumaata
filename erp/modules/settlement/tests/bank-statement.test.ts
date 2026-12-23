import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { InvalidBankStatement, parseBankStatement } from "../mod.ts"
import { bankStatementFromRows } from "../src/bank-statement.ts"

const header = "date,description,reference,amount"

const rejection = (content: string) =>
  Effect.flip(parseBankStatement(content)).pipe(
    Effect.map((error) => {
      assert.instanceOf(error, InvalidBankStatement)

      return [error.row, error.reason] as const
    }),
  )

describe("bank statement profile", () => {
  // [SET-BANK-1]
  it.effect("parses signed exact amounts, quoted fields, and a byte order mark", () =>
    Effect.gen(function* () {
      const lines = yield* parseBankStatement(
        [
          `${String.fromCharCode(0xfeff)}${header}`,
          "2026-10-01,Transfer PT Pembeli,INV-1,39.2",
          '2026-10-02,"Biaya, admin ""bulanan""",,-6500',
          "",
          "2026-10-03,Setoran,  ,1250000.50",
          "",
        ].join("\r\n"),
      )

      assert.deepStrictEqual(lines, [
        {
          lineNumber: 1,
          bookingDate: "2026-10-01",
          description: "Transfer PT Pembeli",
          reference: "INV-1",
          amount: "39.20",
        },
        {
          lineNumber: 2,
          bookingDate: "2026-10-02",
          description: 'Biaya, admin "bulanan"',
          reference: null,
          amount: "-6500.00",
        },
        {
          lineNumber: 3,
          bookingDate: "2026-10-03",
          description: "Setoran",
          reference: null,
          amount: "1250000.50",
        },
      ])
    }),
  )

  // [SET-BANK-1]
  it.effect("rejects the whole file at the first row that breaks the profile", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* rejection("date,memo,reference,amount\n"), [
        1,
        "the header must be date,description,reference,amount",
      ])
      assert.deepStrictEqual(yield* rejection(`${header}\n`), [1, "no statement lines"])

      assert.deepStrictEqual(
        yield* rejection(`${header}\n2026-10-01,Ok,,10.00\n2026-02-30,Bad,,1`),
        [3, "date must be YYYY-MM-DD"],
      )

      assert.deepStrictEqual(yield* rejection(`${header}\n2026-10-01,Ok,,1.005`), [
        2,
        "amount must be a signed decimal with at most two decimals",
      ])

      assert.deepStrictEqual(yield* rejection(`${header}\n2026-10-01,Ok,,1.000,extra`), [
        2,
        "expected 4 fields",
      ])
      assert.deepStrictEqual(yield* rejection(`${header}\n2026-10-01,Ok,,0.00`), [
        2,
        "amount must not be zero",
      ])
      assert.deepStrictEqual(yield* rejection(`${header}\n2026-10-01,,,5`), [
        2,
        "description is required, at most 512 characters",
      ])
      assert.deepStrictEqual(yield* rejection(`${header}\n2026-10-01,"open,,5`), [
        2,
        "quotes must wrap whole fields and be closed",
      ])

      // A long unterminated quote is rejected without catastrophic backtracking.
      assert.deepStrictEqual(yield* rejection(`${header}\n2026-10-01,"${"a,".repeat(200_000)}`), [
        2,
        "quotes must wrap whole fields and be closed",
      ])
      assert.deepStrictEqual(yield* rejection(`${header}\n2026-10-01,"a"b,,5`), [
        2,
        "quotes must wrap whole fields and be closed",
      ])
    }),
  )

  // [SET-BANK-1]
  it.effect(
    "reads semicolons, where the comma is the decimal sign, and never guesses thousands",
    () =>
      Effect.gen(function* () {
        const semicolons = header.replaceAll(",", ";")

        const lines = yield* parseBankStatement(
          `${semicolons}\r\n2026-10-01;Transfer, PT Maju;INV-1;-39,2\r\n2026-10-02;Setoran;;1500000.50\r\n`,
        )

        assert.deepStrictEqual(
          lines.map(({ description, amount }) => [description, amount]),
          [
            ["Transfer, PT Maju", "-39.20"],
            ["Setoran", "1500000.50"],
          ],
        )

        const amountRejected = [
          2,
          "amount must be a signed decimal with at most two decimals",
        ] as const

        for (const amount of ["1.500", "1,500", "1.500,50", "1,2,3"]) {
          assert.deepStrictEqual(
            yield* rejection(`${semicolons}\n2026-10-01;Ok;;${amount}`),
            amountRejected,
          )
        }

        // With commas between the fields, a decimal comma stays an error.
        assert.deepStrictEqual(yield* rejection(`${header}\n2026-10-01,Ok,,"39,2"`), amountRejected)
      }),
  )

  // [SET-BANK-1]
  it.effect("writes workbook rows as the same profile", () =>
    Effect.gen(function* () {
      const names = header.split(",")

      const text = yield* bankStatementFromRows([
        [...names, ""],
        [{ date: "2026-10-01" }, 'Biaya "bulanan", admin', "", "-6500", ""],
        ["2026-10-02", "Setoran", "00123", "22.7", ""],
      ])

      assert.deepStrictEqual(
        (yield* parseBankStatement(text)).map((line) => [
          line.bookingDate,
          line.description,
          line.reference,
          line.amount,
        ]),
        [
          ["2026-10-01", 'Biaya "bulanan", admin', null, "-6500.00"],
          ["2026-10-02", "Setoran", "00123", "22.70"],
        ],
      )

      const unclear = yield* Effect.flip(
        bankStatementFromRows([names, ["2026-10-01", "Ok", { date: "2026-10-01" }, "5"]]),
      )

      assert.deepStrictEqual(
        [unclear.row, unclear.reason],
        [2, "the reference cell does not hold what it shows; store it as text"],
      )
    }),
  )

  // [SET-BANK-1]
  it.effect("refuses text that was not UTF-8, and keeps Chinese text that is", () =>
    Effect.gen(function* () {
      const file = (transfer: Uint8Array) =>
        new TextDecoder().decode(
          Buffer.concat([
            Buffer.from(`${header}\n2026-10-01,Ok,,5\n2026-10-02,`),
            transfer,
            Buffer.from(",,6"),
          ]),
        )

      const gbk = Uint8Array.of(0xd7, 0xaa, 0xd5, 0xcb)

      assert.deepStrictEqual(yield* rejection(file(gbk)), [
        3,
        "text is damaged; save the file as UTF-8 or XLSX",
      ])

      const [, line] = yield* parseBankStatement(file(Buffer.from("转账")))

      assert.strictEqual(line?.description, "转账")
    }),
  )
})
