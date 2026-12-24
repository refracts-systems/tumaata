import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { Database, uuidv7 } from "../../../../framework/foundation/mod.ts"
import { AuthorizationService } from "../../../../framework/modules/authorization/mod.ts"
import { NumberingLive } from "../../../../framework/modules/numbering/mod.ts"
import { accessFixture } from "../../../../tests/support/access-fixture.ts"
import { OpenAccountDays } from "../../../../tests/support/open-account-days.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import {
  AccountingCapabilities,
  ExchangeRateService,
  ExchangeRatesLive,
  GeneralLedgerLive,
  GeneralLedgerService,
} from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]

// ADR-0187: each ledger report answers a limited reader for their legal entity and no other.
it.effect.skipIf(databaseUrl === undefined)(
  "shows ledger reports of one legal entity to a person limited to it",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { database, authorization, roles, people, allow, as, addLegalEntity } =
          yield* accessFixture(client, ["admin", "clerk", "controller"])

        yield* allow(people.admin, ["authorization.role.configure", "authorization.role.assign"])
        yield* allow(people.controller, [AccountingCapabilities.ledgerRead])
        const here = yield* addLegalEntity
        const elsewhere = yield* addLegalEntity
        const admin = as(people.admin)

        const role = yield* roles.create({
          ...admin,
          name: "Buku besar",
          capabilities: [AccountingCapabilities.ledgerRead],
        })

        yield* roles.grant({
          ...admin,
          roleId: role.id,
          userAccountId: people.clerk,
          legalEntityId: here,
          reason: "Jabatan",
        })

        const base = Layer.merge(
          Layer.succeed(Database, database),
          Layer.succeed(AuthorizationService, authorization),
        )

        yield* Effect.gen(function* () {
          const ledger = yield* GeneralLedgerService
          const rates = yield* ExchangeRateService
          const period = { from: "2026-10-01", to: "2026-10-31" }

          const outcomes = (userAccountId: string, legalEntityId: string) => {
            const scope = { ...as(userAccountId), legalEntityId }

            const reads: ReadonlyArray<Effect.Effect<unknown, { readonly _tag: string }>> = [
              ledger.trialBalance({ ...scope, ...period }),
              ledger.profitAndLoss({ ...scope, ...period }),
              ledger.balanceSheet({ ...scope, asOf: period.to }),
              ledger.generalLedger({ ...scope, ...period, accountId: uuidv7() }),
              ledger.roleBalance({ ...scope, role: "cash", asOf: period.to }),
              ledger.verifyMigrationClearing({ ...scope, asOf: period.to }),
            ]

            return Effect.forEach(reads, (read) =>
              read.pipe(
                Effect.as("read"),
                Effect.catch(({ _tag }) => Effect.succeed(_tag)),
              ),
            )
          }

          // The entity has no accounts yet: the last three get past the check and miss their rows.
          const answered = [
            "read",
            "read",
            "read",
            "AccountNotFound",
            "PostingRuleNotFound",
            "PostingRuleNotFound",
          ]

          const denied = answered.map(() => "AuthorizationDenied")
          assert.deepStrictEqual(yield* outcomes(people.clerk, here), answered)
          assert.deepStrictEqual(yield* outcomes(people.clerk, elsewhere), denied)
          assert.deepStrictEqual(yield* outcomes(people.controller, here), answered)
          assert.deepStrictEqual(yield* outcomes(people.controller, elsewhere), answered)

          // Rates belong to the whole tenant, so reading the ledger no longer reads them.
          const rate = (userAccountId: string) =>
            rates.find({
              ...as(userAccountId),
              fromCurrency: "USD",
              toCurrency: "IDR",
              asOf: period.to,
            })

          assert.strictEqual(
            (yield* Effect.flip(rate(people.controller)))._tag,
            "AuthorizationDenied",
          )
          yield* allow(people.controller, [AccountingCapabilities.exchangeRateRead])
          assert.isNull(yield* rate(people.controller))
        }).pipe(
          Effect.provide(
            Layer.merge(GeneralLedgerLive, ExchangeRatesLive).pipe(
              Layer.provide(
                Layer.merge(OpenAccountDays, NumberingLive.pipe(Layer.provideMerge(base))),
              ),
            ),
          ),
        )
      }),
    ),
  { timeout: 120_000 },
)
