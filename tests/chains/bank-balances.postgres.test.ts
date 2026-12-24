import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { runMigrations } from "../../framework/platform/mod.ts"
import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import {
  BankStatementUnbalanced,
  InvalidBankStatement,
  SettlementCapabilities,
  SettlementService,
} from "../../erp/modules/settlement/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const principal = { userAccountId: "bank-user", sessionId: "bank-session" }

const file = (...rows: ReadonlyArray<string>) =>
  ["date,description,reference,amount", ...rows].join("\n")

// [SET-BANK-5]
it.effect.skipIf(databaseUrl === undefined)(
  "checks the balances of a statement and shows where statements do not follow each other",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const grants = [
          ...Object.values(AccountingCapabilities),
          ...Object.values(PartyCapabilities),
          ...Object.values(SettlementCapabilities),
        ].map((capability) => ({ userAccountId: principal.userAccountId, tenantId, capability }))

        yield* Effect.gen(function* () {
          const ledger = yield* GeneralLedgerService
          const party = yield* PartyService
          const settlement = yield* SettlementService
          const scope = { principal, tenantId }

          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })

          const bank = yield* ledger.createAccount({
            ...scope,
            code: "BANK-MAIN",
            name: "BANK-MAIN",
            type: "asset",
          })

          const days = (from: string, to: string, opening: string, closing: string) => ({
            from: `2026-10-${from}`,
            to: `2026-10-${to}`,
            opening,
            closing,
          })

          const importFile = (
            sourceName: string,
            content: string,
            balances?: ReturnType<typeof days>,
          ) => {
            const statement = {
              ...scope,
              legalEntityId,
              bankAccountId: bank.id,
              sourceName,
              content,
            }

            return settlement.importBankStatement(
              balances === undefined ? statement : { ...statement, balances },
            )
          }

          const view = settlement.bankReconciliation({
            ...scope,
            legalEntityId,
            bankAccountId: bank.id,
          })

          const balancesNow = Effect.map(view, ({ balances }) => balances)

          const gaps = Effect.map(balancesNow, (balances) =>
            balances.gaps.map((gap) => [
              gap.sourceName,
              gap.opening,
              gap.expected,
              gap.knownThrough,
              gap.earlierSourceName,
            ]),
          )

          // Without balances nothing is claimed, and the report says how many statements lack them.
          const plain = yield* importFile("plain.csv", file("2026-09-30,Setoran,,5.00"))

          assert.isNull(plain.balances)
          assert.deepStrictEqual(yield* balancesNow, { last: null, gaps: [], withoutBalances: 1 })

          // A file that does not add up, or has a line on another day, stores nothing.
          const day1 = file("2026-10-01,Setoran,,100.00", "2026-10-01,Biaya,,-6.50")

          const wrong = yield* Effect.flip(
            importFile("day1.csv", day1, days("01", "01", "1000.00", "1100.00")),
          )

          assert.instanceOf(wrong, BankStatementUnbalanced)
          assert.deepInclude(wrong, { closing: "1100.00", computed: "1093.50" })

          const otherDay = yield* Effect.flip(
            importFile("day1.csv", day1, days("02", "02", "1000.00", "1093.50")),
          )

          assert.instanceOf(otherDay, InvalidBankStatement)
          assert.deepInclude(otherDay, { row: 2 })
          assert.strictEqual((yield* balancesNow).withoutBalances, 1)

          const first = yield* importFile("day1.csv", day1, days("01", "01", "1000.00", "1093.50"))

          assert.deepStrictEqual(first.balances, days("01", "01", "1000.00", "1093.50"))
          assert.deepStrictEqual(yield* gaps, [])

          // Day 3 comes before day 2, so day 2 is missing until it arrives.
          yield* importFile(
            "day3.csv",
            file("2026-10-03,Tagihan,,-200.00"),
            days("03", "03", "1143.50", "943.50"),
          )

          assert.deepStrictEqual(yield* gaps, [
            ["day3.csv", "1143.50", "1093.50", "2026-10-01", "day1.csv"],
          ])

          yield* importFile(
            "day2.csv",
            file("2026-10-02,Setoran,,50.00"),
            days("02", "02", "1093.50", "1143.50"),
          )

          assert.deepStrictEqual(yield* gaps, [])

          // Two quiet days have the same empty file, and are two statements.
          const quiet = (day: string) =>
            importFile(`day${day}.csv`, file(), days(day, day, "943.50", "943.50"))

          const day4 = yield* quiet("04")
          const day5 = yield* quiet("05")

          assert.notStrictEqual(day4.id, day5.id)
          assert.strictEqual(day4.lineCount, 0)
          assert.deepStrictEqual(yield* quiet("05"), day5)

          assert.deepStrictEqual(
            yield* settlement.decideBankRepeats({
              ...scope,
              statementId: day4.id,
              decision: "repeated",
            }),
            { lines: [] },
          )

          // The month holds every day so far, so its days open where the month stands on that day.
          const month = [
            "2026-10-01,Setoran,,100.00",
            "2026-10-01,Biaya,,-6.50",
            "2026-10-02,Setoran,,50.00",
            "2026-10-03,Tagihan,,-200.00",
            "2026-10-20,Setoran,,56.50",
          ]

          yield* importFile("month.csv", file(...month), days("01", "31", "1000.00", "1000.00"))

          assert.deepStrictEqual(yield* gaps, [])

          yield* importFile(
            "day20.csv",
            file("2026-10-20,Setoran,,56.50"),
            days("20", "20", "900.00", "956.50"),
          )

          assert.deepStrictEqual(yield* gaps, [
            ["day20.csv", "900.00", "943.50", "2026-10-19", "month.csv"],
          ])

          // A new statement of the same days replaces balances that were typed wrong.
          yield* importFile(
            "day20-again.csv",
            file("2026-10-20,Setoran,,56.50"),
            days("20", "20", "943.50", "1000.00"),
          )

          assert.deepStrictEqual(yield* gaps, [])

          // The last balance of the bank stands beside the books of that day.
          const buyer = yield* party.create({ ...scope, kind: "organization", name: "PT Pembeli" })

          const receive = (paymentDate: string, amount: string) =>
            settlement.receivePayment({
              ...scope,
              legalEntityId,
              partyId: buyer.id,
              paymentDate,
              amount,
              cashAccountId: bank.id,
              allocations: [],
            })

          yield* receive("2026-10-31", "990.00")
          yield* receive("2026-11-01", "5.00")

          assert.deepInclude((yield* balancesNow).last, {
            sourceName: "month.csv",
            on: "2026-10-31",
            bank: "1000.00",
            book: "990.00",
          })
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 120_000 },
)
