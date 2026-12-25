import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import {
  BankFileRefused,
  BankStatementUnbalanced,
  InvalidBankAccountNumber,
  SettlementCapabilities,
  SettlementService,
} from "../../erp/modules/settlement/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const principal = { userAccountId: "bank-user", sessionId: "bank-session" }
const reader = { userAccountId: "bank-reader", sessionId: "reader-session" }

const statement = (
  day: string,
  [opening, closing]: readonly [string, string],
  lines: ReadonlyArray<string>,
  { account = "123-00-1234567-8", currency = "EUR" } = {},
) =>
  [
    ":20:STMT",
    `:25:${account}`,
    ":28C:1/1",
    // Dated on the day before, as some banks do.
    `:60F:C261130${currency}${opening}`,
    ...lines.map((line) => `:61:${day}${line}`),
    `:62F:C${day}${currency}${closing}`,
    "-",
  ].join("\n")

// [SET-BANK-6]
it.effect.skipIf(databaseUrl === undefined)(
  "imports the MT940 files of the bank account whose number they name, whole or not at all",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const grants = [
          ...[
            ...Object.values(AccountingCapabilities),
            ...Object.values(SettlementCapabilities),
          ].map((capability) => ({ userAccountId: principal.userAccountId, tenantId, capability })),
          {
            userAccountId: reader.userAccountId,
            tenantId,
            capability: SettlementCapabilities.bankStatementImport,
          },
        ]

        yield* Effect.gen(function* () {
          const ledger = yield* GeneralLedgerService
          const settlement = yield* SettlementService
          const scope = { principal, tenantId, legalEntityId }

          const currency = yield* ledger.baseCurrency(scope)

          const bank = yield* ledger.createAccount({
            principal,
            tenantId,
            code: "BANK-MAIN",
            name: "BANK-MAIN",
            type: "asset",
          })

          const account = { ...scope, bankAccountId: bank.id }

          const importFile = (content: string, sourceName = "dec.sta") =>
            settlement.importBankFile({ ...account, sourceName, format: "mt940", content })

          const refusal = (content: string) =>
            Effect.map(Effect.flip(importFile(content)), (error) => {
              assert.instanceOf(error, BankFileRefused)

              return error.reason
            })

          const first = statement("261201", ["100,", "150,"], ["C50,NTRFINV-1"], { currency })
          const second = statement("261202", ["150,", "120,"], ["D30,NCHGNONREF"], { currency })

          // Without a number nothing says that the file belongs to this account.
          assert.strictEqual(yield* refusal(first), "no-account-number")

          const record = (number: string) =>
            settlement.recordBankAccountNumber({ ...account, number })

          assert.instanceOf(yield* Effect.flip(record("no")), InvalidBankAccountNumber)

          const denied = yield* Effect.flip(
            settlement.recordBankAccountNumber({ ...account, principal: reader, number: "12345" }),
          )

          assert.strictEqual(denied._tag, "AuthorizationDenied")

          yield* record("999 999")
          assert.strictEqual(yield* refusal(first), "another-account")

          yield* record("123 0012 345678")
          const { numbers } = yield* record("1230012345678")

          assert.deepStrictEqual(
            numbers.map(({ number }) => number),
            ["1230012345678", "999999"],
          )

          const changed = yield* Effect.promise(() =>
            client`delete from settlement.bank_account_numbers`.then(
              () => "changed",
              () => "refused",
            ),
          )

          assert.strictEqual(changed, "refused")

          const other = statement("261202", ["1,", "1,"], [], { account: "55555", currency })
          assert.strictEqual(yield* refusal(`${first}\n${other}`), "several-accounts")

          const foreign = statement("261201", ["1,", "1,"], [], { currency: "XTS" })
          assert.strictEqual(yield* refusal(foreign), "another-currency")

          // The second statement does not add up, so the first is not stored either.
          const wrong = statement("261202", ["150,", "121,"], ["D30,NCHGNONREF"], { currency })

          assert.instanceOf(
            yield* Effect.flip(importFile(`${first}\n${wrong}`)),
            BankStatementUnbalanced,
          )

          const view = settlement.bankReconciliation(account)
          assert.lengthOf((yield* view).lines, 0)

          const file = yield* importFile(`${first}\n${second}`)

          assert.deepStrictEqual(
            file.statements.map(({ balances, lineCount }) => ({ balances, lineCount })),
            [
              {
                balances: {
                  from: "2026-12-01",
                  to: "2026-12-01",
                  opening: "100.00",
                  closing: "150.00",
                },
                lineCount: 1,
              },
              {
                balances: {
                  from: "2026-12-02",
                  to: "2026-12-02",
                  opening: "150.00",
                  closing: "120.00",
                },
                lineCount: 1,
              },
            ],
          )

          // The same file again is the same statements, under any name and with the BIC of the bank.
          const again = yield* importFile(
            `${first}\n${second}`.replaceAll(":25:", ":25:BANKIDJA/"),
            "again.sta",
          )

          assert.deepStrictEqual(again, file)

          const report = yield* view
          assert.lengthOf(report.lines, 2)
          assert.lengthOf(report.balances.gaps, 0)

          // A CSV of the same day repeats the line, in whatever words.
          const csv = yield* settlement.importBankStatement({
            ...account,
            sourceName: "dec.csv",
            content: "date,description,reference,amount\n2026-12-01,Transfer in,,50.00",
          })

          assert.strictEqual(csv.suspectedCount, 1)
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 60_000 },
)
