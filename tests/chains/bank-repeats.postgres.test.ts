import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { uuidv7 } from "../../framework/foundation/mod.ts"
import { AuthorizationDenied } from "../../framework/modules/authorization/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import {
  AccountingCapabilities,
  AccountNotFound,
  GeneralLedgerService,
} from "../../erp/modules/accounting/mod.ts"
import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import {
  BankLineNotFound,
  BankLineRepeatConflict,
  BankStatementNotFound,
  SettlementCapabilities,
  SettlementService,
} from "../../erp/modules/settlement/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { postgresConstraint } from "../support/postgres-error.ts"

const databaseUrl = process.env["DATABASE_URL"]
const principal = { userAccountId: "bank-user", sessionId: "bank-session" }
const reader = { userAccountId: "bank-reader", sessionId: "reader-session" }

const postgresFailure = <A>(effect: () => Promise<A>) =>
  Effect.tryPromise({ try: effect, catch: (cause) => cause }).pipe(Effect.flip)

const file = (...rows: ReadonlyArray<string>) =>
  ["date,description,reference,amount", ...rows].join("\n")

// [SET-BANK-4]
it.effect.skipIf(databaseUrl === undefined)(
  "suspects lines that repeat an earlier statement and lets a person decide",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const grants = [
          ...[
            ...Object.values(AccountingCapabilities),
            ...Object.values(PartyCapabilities),
            ...Object.values(SettlementCapabilities),
          ].map((capability) => ({ userAccountId: principal.userAccountId, tenantId, capability })),
          {
            userAccountId: reader.userAccountId,
            tenantId,
            capability: SettlementCapabilities.reportRead,
          },
        ]

        yield* Effect.gen(function* () {
          const ledger = yield* GeneralLedgerService
          const party = yield* PartyService
          const settlement = yield* SettlementService
          const scope = { principal, tenantId }

          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })

          const account = (code: string) =>
            ledger.createAccount({ ...scope, code, name: code, type: "asset" })

          const bank = yield* account("BANK-MAIN")
          const racedBank = yield* account("BANK-RACED")

          const importFile = (sourceName: string, content: string, bankAccountId = bank.id) =>
            settlement.importBankStatement({
              ...scope,
              legalEntityId,
              bankAccountId,
              sourceName,
              content,
            })

          const view = (bankAccountId = bank.id) =>
            settlement.bankReconciliation({ ...scope, legalEntityId, bankAccountId })

          const repeats = (status: "suspected" | "repeated" | "separate" = "suspected") =>
            settlement.listBankRepeats({
              principal: reader,
              tenantId,
              legalEntityId,
              bankAccountId: bank.id,
              status,
            })

          const openLines = Effect.map(view(), ({ lines }) =>
            lines.map((line) => `${line.sourceName}:${line.lineNumber}`),
          )

          // Two equal fees on one day in one file are both new.
          const day1 = yield* importFile(
            "day1.csv",
            file(
              "2026-10-01,Setoran,D-1,100.00",
              "2026-10-01,Biaya,,-6.50",
              "2026-10-01,Biaya,,-6.50",
            ),
          )

          assert.strictEqual(day1.suspectedCount, 0)

          // The month words the deposit differently and holds a third fee and another day.
          const monthFile = file(
            "2026-10-01,TRSF SETORAN,,100",
            "2026-10-01,Biaya,,-6.50",
            "2026-10-01,Biaya,,-6.50",
            "2026-10-01,Biaya,,-6.50",
            "2026-10-02,Bunga,,1.00",
          )

          const month = yield* importFile("month.csv", monthFile)

          assert.strictEqual(month.lineCount, 5)
          assert.strictEqual(month.suspectedCount, 3)

          assert.deepStrictEqual(
            (yield* repeats()).map((repeat) => [
              repeat.lineNumber,
              repeat.amount,
              repeat.status,
              `${repeat.earlier.sourceName}:${repeat.earlier.lineNumber}`,
            ]),
            [
              [1, "100.00", "suspected", "day1.csv:1"],
              [2, "-6.50", "suspected", "day1.csv:2"],
              [3, "-6.50", "suspected", "day1.csv:3"],
            ],
          )

          const before = yield* view()

          assert.strictEqual(before.suspectedCount, 3)
          assert.deepStrictEqual(yield* openLines, [
            "day1.csv:1",
            "day1.csv:2",
            "day1.csv:3",
            "month.csv:4",
            "month.csv:5",
          ])

          // The same file again is still the same statement.
          assert.deepStrictEqual(yield* importFile("month.csv", monthFile), month)

          const [deposit] = yield* repeats()
          const suspected = deposit!.lineId

          const buyer = yield* party.create({ ...scope, kind: "organization", name: "PT Pembeli" })

          const payment = yield* settlement.receivePayment({
            ...scope,
            legalEntityId,
            partyId: buyer.id,
            paymentDate: "2026-10-01",
            amount: "100.00",
            cashAccountId: bank.id,
            allocations: [],
          })

          const match = (lineId: string) =>
            settlement.matchBankLine({ ...scope, lineId, paymentId: payment.id, amount: "100.00" })

          const decide = (lineId: string, decision: "repeated" | "separate") =>
            settlement.decideBankRepeats({ ...scope, lineId, decision })

          const conflict = <A, E, R>(command: Effect.Effect<A, E, R>) =>
            Effect.map(Effect.flip(command), (error) => {
              assert.instanceOf(error, BankLineRepeatConflict)

              return error.reason
            })

          assert.strictEqual(yield* conflict(match(suspected)), "suspected")

          // A separate transaction can be matched, and then no longer be called a repeat.
          assert.deepStrictEqual(yield* decide(suspected, "separate"), {
            lines: [{ lineId: suspected, status: "separate" }],
          })
          assert.isTrue((yield* openLines).includes("month.csv:1"))

          const matched = yield* match(suspected)

          assert.strictEqual(yield* conflict(decide(suspected, "repeated")), "matched")

          yield* settlement.reverseBankMatch({ ...scope, matchId: matched.id })
          yield* decide(suspected, "repeated")
          yield* decide(suspected, "repeated")

          assert.strictEqual(yield* conflict(match(suspected)), "repeated")

          // Deciding a statement settles only what is still open, and keeps every decision.
          const rest = yield* settlement.decideBankRepeats({
            ...scope,
            statementId: month.id,
            decision: "repeated",
          })

          assert.strictEqual(rest.lines.length, 2)
          assert.deepStrictEqual(yield* repeats(), [])
          assert.strictEqual((yield* repeats("repeated")).length, 3)
          assert.strictEqual((yield* view()).suspectedCount, 0)
          assert.deepStrictEqual(yield* openLines, [
            "day1.csv:1",
            "day1.csv:2",
            "day1.csv:3",
            "month.csv:4",
            "month.csv:5",
          ])

          const history = yield* Effect.promise(
            () => client<{ repeated: boolean }[]>`
              select repeated from settlement.bank_line_repeat_decisions
              where line_id = ${suspected} order by decision_number
            `,
          )

          assert.deepStrictEqual(
            history.map((row) => row.repeated),
            [false, true],
          )

          // A third file counts the money once: repeats of the month are not counted again.
          const quarter = yield* importFile(
            "quarter.csv",
            file(...Array.from({ length: 4 }, () => "2026-10-01,Biaya,,-6.50")),
          )

          assert.strictEqual(quarter.suspectedCount, 3)

          // Failures a caller can act on.
          const newLine = before.lines[0]!.id

          assert.strictEqual(yield* conflict(decide(newLine, "repeated")), "not_suspected")
          assert.instanceOf(yield* Effect.flip(decide(uuidv7(), "repeated")), BankLineNotFound)
          assert.instanceOf(
            yield* Effect.flip(
              settlement.decideBankRepeats({
                ...scope,
                statementId: uuidv7(),
                decision: "repeated",
              }),
            ),
            BankStatementNotFound,
          )
          assert.instanceOf(
            yield* Effect.flip(
              settlement.decideBankRepeats({
                principal: reader,
                tenantId,
                lineId: suspected,
                decision: "separate",
              }),
            ),
            AuthorizationDenied,
          )
          assert.instanceOf(
            yield* Effect.flip(importFile("x.csv", monthFile, uuidv7())),
            AccountNotFound,
          )

          // A line nobody decided about still counts, because it can be a separate transaction.
          const undecidedBank = yield* account("BANK-UNDECIDED")
          const fee = "2026-10-01,Biaya,,-6.50"

          yield* importFile("a.csv", file(fee), undecidedBank.id)

          const second = yield* importFile(
            "b.csv",
            file("2026-10-01,Biaya lain,,-6.50"),
            undecidedBank.id,
          )

          const both = yield* importFile(
            "c.csv",
            file(fee, "2026-10-01,Biaya lain,,-6.50"),
            undecidedBank.id,
          )

          assert.strictEqual(both.suspectedCount, 2)

          yield* settlement.decideBankRepeats({
            ...scope,
            statementId: second.id,
            decision: "separate",
          })

          const undecided = yield* view(undecidedBank.id)

          assert.strictEqual(undecided.suspectedCount, 2)
          assert.deepStrictEqual(
            undecided.lines.map((line) => line.sourceName),
            ["a.csv", "b.csv"],
          )

          // Overlapping files at the same time: one is new, the other is suspected.
          const raced = yield* Effect.all(
            ["A", "B", "C", "D"].map((name) =>
              importFile(
                `${name}.csv`,
                file(
                  "2026-10-05,Setoran,,7.00",
                  `2026-10-06,Only ${name},,1.0${name.charCodeAt(0) - 64}`,
                ),
                racedBank.id,
              ),
            ),
            { concurrency: 4 },
          )

          assert.strictEqual(
            raced.reduce((sum, statement) => sum + statement.suspectedCount, 0),
            3,
          )
          assert.strictEqual((yield* view(racedBank.id)).suspectedCount, 3)
          assert.strictEqual((yield* view(racedBank.id)).lines.length, 5)

          // The database refuses what the service would.
          const forced = yield* postgresFailure(() =>
            client.begin(
              (transaction) => transaction`
                insert into settlement.bank_line_matches
                  (tenant_id, line_id, payment_id, amount, matched_by)
                values (${tenantId}, ${suspected}, ${payment.id}, 1.00, 'sql')
              `,
            ),
          )

          assert.strictEqual(postgresConstraint(forced), "bank_line_repeats_unmatched_check")

          const erased = yield* postgresFailure(
            () => client`delete from settlement.bank_line_repeat_decisions`,
          )

          assert.strictEqual(postgresConstraint(erased), "settlement_bank_evidence_immutable")
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 180_000 },
)
