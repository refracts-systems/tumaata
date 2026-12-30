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
  PaymentApprovalSubject,
  SettlementCapabilities,
  SettlementService,
} from "../../erp/modules/settlement/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { ApprovalCapabilities, ApprovalService } from "../../framework/modules/approvals/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { postgresConstraint } from "../support/postgres-error.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const payer = person("payer")
const clerk = person("records-clerk")
const manager = person("finance-manager")
const day = "2026-12-20"

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, {
    onSuccess: () => null,
    onFailure: (error) => ("reason" in error ? `${error._tag}: ${error.reason}` : error._tag),
  })

// [SET-PAYEE-2] [SET-APPROVE-1] [SET-APPROVE-2] ADR-0262
it.effect.skipIf(databaseUrl === undefined)(
  "names the bank account a payment goes to, keeps it as it was, and approves that account alone",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const grants = [payer, clerk, manager].flatMap(({ userAccountId }) =>
          [
            ...Object.values(AccountingCapabilities),
            ...Object.values(ApprovalCapabilities),
            ...Object.values(PartyCapabilities),
            ...Object.values(SettlementCapabilities),
          ].map((capability) => ({ userAccountId, tenantId, capability })),
        )

        yield* Effect.gen(function* () {
          const ledger = yield* GeneralLedgerService
          const party = yield* PartyService
          const contacts = yield* PartyContactService
          const approvals = yield* ApprovalService
          const settlement = yield* SettlementService
          const check = yield* PayeeAccountCheckService
          const scope = { principal: payer, tenantId }

          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })

          const cashAccount = (code: string) =>
            ledger.createAccount({ ...scope, code, name: code, type: "asset" })

          const bank = yield* cashAccount("BANK-MAIN")
          const drawer = yield* cashAccount("DRAWER")

          const supplier = Effect.fnUntraced(function* (name: string) {
            const { id } = yield* party.create({ ...scope, kind: "organization", name })
            yield* party.assignRole({ ...scope, partyId: id, role: "supplier" })
            yield* party.createRelationship({
              ...scope,
              partyId: id,
              legalEntityId,
              kind: "supplier",
            })

            return id
          })

          const add = (partyId: string, accountNumber: string, principal = clerk) =>
            contacts.addBankAccount({
              principal,
              tenantId,
              partyId,
              bankName: "Bank Central",
              accountNumber,
              accountHolder: "PT Pemasok",
              currency: "IDR",
            })

          const confirmed = Effect.fnUntraced(function* (partyId: string, accountNumber: string) {
            const { id } = yield* add(partyId, accountNumber)
            yield* contacts.confirmBankAccount({
              principal: manager,
              tenantId,
              partyId,
              bankAccountId: id,
            })

            return id
          })

          const payment = (partyId: string) => ({
            ...scope,
            paymentId: uuidv7(),
            legalEntityId,
            partyId,
            paymentDate: day,
            amount: "10.00",
            cashAccountId: bank.id,
            allocations: [],
          })

          const to = (partyId: string, payeeAccountId: string) => ({
            ...payment(partyId),
            payeeAccountId,
          })

          const choices = (partyId: string) =>
            settlement
              .listPayeeAccounts({ ...scope, legalEntityId, partyId })
              .pipe(
                Effect.map((accounts) =>
                  accounts
                    .map(({ accountNumber, lastPaidOn, proposed }) => [
                      accountNumber,
                      lastPaidOn,
                      proposed,
                    ])
                    .toSorted(([left], [right]) => String(left).localeCompare(String(right))),
                ),
              )

          const own = yield* supplier("Pemasok")
          const other = yield* supplier("Pemasok lain")
          const main = yield* confirmed(own, "111")
          const foreign = yield* confirmed(other, "999")

          // The ledger account is a bank from its first statement on.
          yield* settlement.importBankStatement({
            ...scope,
            legalEntityId,
            bankAccountId: bank.id,
            sourceName: "dec.csv",
            content: "date,description,reference,amount\n2026-12-01,Transfer in,,50.00",
          })

          assert.strictEqual(
            yield* refusal(settlement.makePayment(payment(own))),
            "PayeeAccountRefused: missing",
          )
          assert.strictEqual(
            yield* refusal(settlement.requestPayment({ ...payment(own), reason: "Jatuh tempo" })),
            "PayeeAccountRefused: missing",
          )
          assert.strictEqual(
            yield* refusal(settlement.makePayment(to(own, foreign))),
            "PayeeAccountRefused: not_theirs",
          )

          // Cash goes to no bank account.
          const cash = yield* settlement.makePayment({ ...payment(own), cashAccountId: drawer.id })
          assert.isUndefined(cash.payeeAccount)

          // The only confirmed account is proposed, and later the one that was paid last.
          const { id: unchecked } = yield* add(own, "222")
          assert.deepStrictEqual(yield* choices(own), [
            ["111", null, true],
            ["222", null, false],
          ])

          const first = to(own, main)
          const paid = yield* settlement.makePayment(first)

          const kept = {
            bankAccountId: main,
            bankName: "Bank Central",
            accountNumber: "111",
            accountHolder: "PT Pemasok",
          }

          assert.deepStrictEqual(paid.payeeAccount, kept)
          assert.deepStrictEqual((yield* settlement.makePayment(first)).payeeAccount, kept)

          const second = yield* confirmed(own, "333")
          assert.strictEqual(
            yield* refusal(settlement.makePayment({ ...first, payeeAccountId: second })),
            "SettlementIdInUse",
          )
          assert.deepStrictEqual(yield* choices(own), [
            ["111", day, true],
            ["222", null, false],
            ["333", null, false],
          ])

          // Party may correct an account later; the payment keeps what was used.
          for (const change of [
            () => client`update settlement.payment_payees set account_number = '0'`,
            () => client`delete from settlement.payment_payees`,
          ]) {
            const refused = yield* Effect.flip(
              Effect.tryPromise({ try: change, catch: (error) => error }),
            )

            assert.strictEqual(postgresConstraint(refused), "settlement_payment_payee_immutable")
          }

          yield* approvals.configurePolicy({
            reason: "Agreed with finance",
            ...scope,
            subjectType: PaymentApprovalSubject.subjectType,
            steps: [
              {
                above: "0.00",
                tests: [{ measure: "bank_account", oneOf: ["changed", "unconfirmed"] }],
                approverCapability: SettlementCapabilities.paymentApprove,
              },
            ],
          })

          // New accounts that are not used do not hold back a payment to the usual one.
          yield* settlement.makePayment(to(own, main))

          const moved = to(own, second)
          const { approval } = yield* settlement.requestPayment({ ...moved, reason: "Pindah" })
          assert.strictEqual(approval?.measures["bank_account"], "changed")

          const shown = yield* settlement.getPaymentRequest({
            principal: manager,
            tenantId,
            paymentId: moved.paymentId,
          })

          assert.strictEqual(shown.payment.payeeAccount?.accountNumber, "333")

          yield* approvals.decide({
            principal: manager,
            tenantId,
            requestId: approval!.id,
            decision: "approve",
            reason: "Sudah ditelepon",
          })
          assert.strictEqual(
            yield* refusal(settlement.makePayment({ ...moved, payeeAccountId: unchecked })),
            "PaymentRequestChanged",
          )

          // Another number on the approved account voids it as well.
          const rename = (accountNumber: string) =>
            Effect.promise(
              () => client`
                update party.party_bank_accounts set account_number = ${accountNumber}
                where id = ${second}
              `,
            )

          yield* rename("3333")
          assert.strictEqual(yield* refusal(settlement.makePayment(moved)), "PaymentRequestChanged")
          yield* rename("333")

          // An account that is added meanwhile is not the one that was approved, so nothing is voided.
          yield* add(own, "444", payer)
          yield* settlement.makePayment(moved)
          assert.isTrue((yield* choices(own)).some(([number, , last]) => number === "333" && last))

          // Going back to an account that was paid before is no change.
          yield* settlement.makePayment(to(own, main))

          // [SET-PAYEE-1] The payer entered 444 but paid others, so the check finds none of these.
          const toOwnEntry = check.paymentsToOwnEntry({
            ...scope,
            legalEntityId,
            from: day,
            to: day,
          })

          assert.deepStrictEqual(yield* toOwnEntry, [])
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 180_000 },
)
