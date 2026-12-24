import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import {
  PartyCapabilities,
  PartyContactService,
  PartyService,
} from "../../erp/modules/party/mod.ts"
import {
  PayeeAccountCheckService,
  SettlementCapabilities,
  SettlementService,
} from "../../erp/modules/settlement/mod.ts"
import { SituationsCapabilities, SituationsService } from "../../erp/modules/situations/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const day = "2026-12-24"

const tagOf = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// ADR-0199 decision 7.
it.effect.skipIf(databaseUrl === undefined)(
  "[SET-PAYEE-1] finds who paid a party whose bank account they had entered, until a second person confirms it",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const fixture = yield* accessFixture(client, ["both", "payer", "second"])
        const { authorization, tenantId, people, allow, as } = fixture

        const { legalEntityId } = yield* Effect.promise(() =>
          seedLegalEntity(client, tenantId, "PT Contoh"),
        )

        yield* Effect.promise(
          () => client`
            insert into accounting.accounting_periods (tenant_id, legal_entity_id, starts_on, ends_on)
            values (${tenantId}, ${legalEntityId}, '2026-01-01', '2026-12-31')
          `,
        )

        yield* allow(people.both, [
          ...Object.values(AccountingCapabilities),
          ...Object.values(PartyCapabilities),
          ...Object.values(SettlementCapabilities),
          ...Object.values(SituationsCapabilities),
        ])
        yield* allow(people.payer, [
          AccountingCapabilities.documentJournalPost,
          SettlementCapabilities.paymentMake,
        ])
        yield* allow(people.second, [
          PartyCapabilities.partyBankAccountConfirm,
          PartyCapabilities.partyRead,
          SettlementCapabilities.reportRead,
        ])

        yield* Effect.gen(function* () {
          const ledger = yield* GeneralLedgerService
          const party = yield* PartyService
          const contacts = yield* PartyContactService
          const settlement = yield* SettlementService
          const check = yield* PayeeAccountCheckService
          const situations = yield* SituationsService
          const both = as(people.both)
          const second = as(people.second)

          yield* ledger.applyChartTemplate({ ...both, legalEntityId, template: "neutral_trading" })

          const supplier = Effect.fnUntraced(function* (name: string) {
            const { id } = yield* party.create({ ...both, kind: "organization", name })
            yield* party.assignRole({ ...both, partyId: id, role: "supplier" })
            yield* party.createRelationship({
              ...both,
              partyId: id,
              legalEntityId,
              kind: "supplier",
            })

            return id
          })

          const account = (partyId: string, accountNumber: string) =>
            contacts.addBankAccount({
              ...both,
              partyId,
              bankName: "Bank Central",
              accountNumber,
              accountHolder: "PT Pemasok",
              currency: "IDR",
            })

          const pay = (by: string, partyId: string, amount: string) =>
            settlement.makePayment({
              ...as(by),
              legalEntityId,
              partyId,
              paymentDate: day,
              amount,
              allocations: [],
            })

          const own = yield* supplier("Dibayar sendiri")
          const apart = yield* supplier("Dibayar orang lain")
          const before = yield* supplier("Dibayar sebelum rekening ada")

          const entered = yield* account(own, "111")
          yield* account(apart, "222")
          const paid = yield* pay(people.both, own, "10.00")
          yield* pay(people.payer, own, "20.00")
          yield* pay(people.payer, apart, "30.00")
          yield* pay(people.both, before, "40.00")
          yield* account(before, "333")

          const found = check.paymentsToOwnEntry({ ...second, legalEntityId, from: day, to: day })

          const line = {
            paymentId: paid.id,
            number: paid.number,
            paymentDate: day,
            partyId: own,
            amount: "10.00",
            madeBy: people.both,
          }

          const shown = { id: entered.id, bankName: "Bank Central", accountNumber: "111" }

          assert.deepStrictEqual(yield* found, [
            { ...line, bankAccounts: [{ ...shown, confirmedBy: null, confirmedAt: null }] },
          ])
          assert.deepStrictEqual(
            yield* check.paymentsToOwnEntry({
              ...second,
              legalEntityId,
              from: "2026-12-25",
              to: "2026-12-31",
            }),
            [],
          )

          const detect = situations.detect({ ...both, legalEntityId, at: `${day}T10:00:00.000Z` })

          const open = Effect.map(situations.list({ ...both, status: "open" }), (items) =>
            items.map(({ type, severity, subjectId }) => [type, severity, subjectId]),
          )

          yield* detect
          assert.deepStrictEqual(yield* open, [["payee_account_unconfirmed", "high", own]])
          assert.include(
            (yield* situations.listInbox(second)).map(({ situationType }) => situationType),
            "payee_account_unconfirmed",
          )

          // The second look is not the first one again.
          const confirm = { partyId: own, bankAccountId: entered.id }
          assert.strictEqual(
            yield* tagOf(contacts.confirmBankAccount({ ...both, ...confirm })),
            "PartyBankAccountEnteredBySelf",
          )
          assert.strictEqual(
            yield* tagOf(contacts.confirmBankAccount({ ...second, ...confirm, partyId: apart })),
            "PartyBankAccountNotFound",
          )

          const confirmed = yield* contacts.confirmBankAccount({ ...second, ...confirm })
          assert.strictEqual(confirmed.confirmedBy, people.second)
          assert.deepStrictEqual(
            yield* contacts.confirmBankAccount({ ...second, ...confirm }),
            confirmed,
          )

          // The payment stays on the report, and nobody is asked any more.
          yield* detect
          assert.deepStrictEqual(yield* open, [])
          assert.deepStrictEqual((yield* found)[0]?.bankAccounts, [
            { ...shown, confirmedBy: people.second, confirmedAt: confirmed.confirmedAt },
          ])
        }).pipe(Effect.provide(erpChainLayers(client, [], authorization)))
      }),
    ),
  { timeout: 120_000 },
)
