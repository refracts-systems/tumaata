import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import {
  PartyCapabilities,
  PartyContactService,
  PartyService,
} from "../../erp/modules/party/mod.ts"
import {
  ProcurementCapabilities,
  ProcurementService,
  PurchaseDocumentService,
} from "../../erp/modules/procurement/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import {
  OrderAdvancesService,
  PaymentApprovalSubject,
  SettlementCapabilities,
  SettlementService,
} from "../../erp/modules/settlement/mod.ts"
import { InventoryCapabilities } from "../../erp/modules/inventory/mod.ts"
import { TaxCapabilities } from "../../erp/modules/tax/mod.ts"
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
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// [SET-APPROVE-1] [SET-APPROVE-2] ADR-0258
it.effect.skipIf(databaseUrl === undefined)(
  "holds a payment for its amount, a new supplier, or a changed bank account until somebody else approves exactly it",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const all = [
          ...Object.values(AccountingCapabilities),
          ...Object.values(ApprovalCapabilities),
          ...Object.values(PartyCapabilities),
          ...Object.values(ProcurementCapabilities),
          ...Object.values(ProductCapabilities),
          ...Object.values(TaxCapabilities),
          ...Object.values(InventoryCapabilities),
          ...Object.values(SettlementCapabilities),
        ]

        const grants = [payer, clerk, manager].flatMap(({ userAccountId }) =>
          all.map((capability) => ({ userAccountId, tenantId, capability })),
        )

        yield* Effect.gen(function* () {
          const ledger = yield* GeneralLedgerService
          const party = yield* PartyService
          const contacts = yield* PartyContactService
          const approvals = yield* ApprovalService
          const settlement = yield* SettlementService
          const advances = yield* OrderAdvancesService
          const products = yield* ProductService
          const procurement = yield* ProcurementService
          const purchasing = yield* PurchaseDocumentService
          const scope = { principal: payer, tenantId }

          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })

          const supplier = Effect.fnUntraced(function* (name: string) {
            const { id } = yield* party.create({ ...scope, kind: "organization", name })
            yield* party.assignRole({ ...scope, partyId: id, role: "supplier" })

            const relationship = yield* party.createRelationship({
              ...scope,
              partyId: id,
              legalEntityId,
              kind: "supplier",
            })

            return { id, relationshipId: relationship.id }
          })

          const addAccount = (partyId: string, accountNumber: string) =>
            contacts.addBankAccount({
              principal: clerk,
              tenantId,
              partyId,
              bankName: "Bank Central",
              accountNumber,
              accountHolder: "PT Pemasok",
              currency: "IDR",
            })

          const confirm = (partyId: string, bankAccountId: string) =>
            contacts.confirmBankAccount({ principal: manager, tenantId, partyId, bankAccountId })

          const payment = (partyId: string, amount: string) => ({
            ...scope,
            paymentId: uuidv7(),
            legalEntityId,
            partyId,
            paymentDate: day,
            amount,
            allocations: [],
          })

          const ask = (money: ReturnType<typeof payment>) =>
            settlement.requestPayment({ ...money, reason: "Jatuh tempo besok" })

          const decide = (
            principal: typeof payer,
            requestId: string,
            decision: "approve" | "reject",
          ) =>
            approvals.decide({
              principal,
              tenantId,
              requestId,
              decision,
              reason: "Sudah dicek",
            })

          const known = yield* supplier("Pemasok lama")
          const changed = yield* supplier("Pemasok ganti rekening")
          const fresh = yield* supplier("Pemasok baru")
          const first = yield* addAccount(changed.id, "111")
          yield* confirm(changed.id, first.id)

          // Without a policy nothing is asked, and these two are paid for the first time.
          assert.isNull((yield* ask(payment(known.id, "10.00"))).approval)
          yield* settlement.makePayment(payment(known.id, "10.00"))
          yield* settlement.makePayment(payment(changed.id, "10.00"))

          const approverCapability = SettlementCapabilities.paymentApprove
          const { subjectType } = PaymentApprovalSubject

          const look = (measure: "payee" | "bank_account", oneOf: ReadonlyArray<string>) => ({
            upTo: "1000.00",
            above: "0.00",
            tests: [{ measure, oneOf }],
            approverCapability,
          })

          yield* approvals.configurePolicy({
            reason: "Agreed with finance",
            ...scope,
            subjectType,
            steps: [
              { above: "1000.00", approverCapability },
              look("payee", ["new"]),
              {
                ...look("bank_account", ["changed", "unconfirmed"]),
                tests: [
                  { measure: "payee", oneOf: ["known"] },
                  { measure: "bank_account", oneOf: ["changed", "unconfirmed"] },
                ],
              },
            ],
          })

          // A supplier that was paid before, on the same account, up to the limit.
          yield* settlement.makePayment(payment(known.id, "1000.00"))
          yield* settlement.makePayment(payment(changed.id, "500.00"))

          // Above the limit: refused without a request, while it waits, and after a rejection.
          const large = payment(known.id, "1000.01")
          const { paymentId: _unnamed, ...unnamed } = large
          assert.strictEqual(
            yield* refusal(settlement.makePayment(unnamed)),
            "PaymentApprovalRequired",
          )
          assert.strictEqual(
            yield* refusal(settlement.makePayment(large)),
            "PaymentApprovalRequired",
          )

          const { approval } = yield* ask(large)
          assert.deepStrictEqual(
            [approval?.status, approval?.amount, approval?.measures],
            ["pending", "1000.01", { payee: "known", bank_account: "settled" }],
          )
          assert.strictEqual((yield* ask(large)).approval?.id, approval!.id)
          assert.strictEqual(
            yield* refusal(ask({ ...large, amount: "2000.00" })),
            "PaymentRequestChanged",
          )

          const shown = yield* settlement.getPaymentRequest({
            principal: manager,
            tenantId,
            paymentId: large.paymentId,
          })

          assert.deepStrictEqual(
            [shown.payment.partyId, shown.payment.amount, shown.paymentDate, shown.approval.id],
            [known.id, "1000.01", day, approval!.id],
          )
          assert.strictEqual(
            yield* refusal(decide(payer, approval!.id, "approve")),
            "SelfApprovalForbidden",
          )

          const refused = yield* refusal(settlement.makePayment(large))
          assert.strictEqual(refused, "PaymentApprovalRequired")
          yield* decide(manager, approval!.id, "approve")

          // An approval that was taken back lets nothing be paid.
          const undo = approvals.takeBackDecision({
            principal: manager,
            tenantId,
            requestId: approval!.id,
          })

          yield* undo
          assert.strictEqual(
            yield* refusal(settlement.makePayment(large)),
            "PaymentApprovalRequired",
          )
          yield* decide(manager, approval!.id, "approve")

          // The approval is for this payment: not another amount, payee, or an earlier day.
          for (const other of [
            { ...large, amount: "1000.02" },
            { ...large, partyId: changed.id },
            { ...large, paymentDate: "2026-12-19" },
          ]) {
            assert.strictEqual(
              yield* refusal(settlement.makePayment(other)),
              "PaymentRequestChanged",
            )
          }

          const paid = yield* settlement.makePayment({ ...large, paymentDate: "2026-12-21" })
          assert.strictEqual(paid.id, large.paymentId)
          assert.strictEqual(yield* refusal(undo), "ApprovalDecisionUsed")
          assert.strictEqual(
            (yield* settlement.makePayment({ ...large, paymentDate: "2026-12-21" })).id,
            paid.id,
          )

          const turnedDown = payment(known.id, "3000.00")
          yield* decide(manager, (yield* ask(turnedDown)).approval!.id, "reject")
          assert.strictEqual(
            yield* refusal(settlement.makePayment(turnedDown)),
            "PaymentApprovalRequired",
          )

          // A new supplier waits also for a small amount; the next payment does not.
          const small = payment(fresh.id, "5.00")
          assert.strictEqual(
            yield* refusal(settlement.makePayment(small)),
            "PaymentApprovalRequired",
          )

          const asked = (yield* ask(small)).approval!
          assert.deepStrictEqual(asked.measures, { payee: "new", bank_account: "settled" })
          yield* decide(manager, asked.id, "approve")

          // [SET-APPROVE-2] An account added after the approval voids it.
          const added = yield* addAccount(fresh.id, "222")
          assert.strictEqual(yield* refusal(settlement.makePayment(small)), "PaymentRequestChanged")

          const again = payment(fresh.id, "5.00")
          const renewed = (yield* ask(again)).approval!
          assert.deepStrictEqual(renewed.measures, { payee: "new", bank_account: "unconfirmed" })

          // Who entered the account that nobody confirmed does not decide.
          assert.strictEqual(
            yield* refusal(decide(clerk, renewed.id, "approve")),
            "SelfApprovalForbidden",
          )
          yield* decide(manager, renewed.id, "approve")

          // Confirming it in the meantime takes away a reason to look, so the approval stands.
          yield* confirm(fresh.id, added.id)
          yield* settlement.makePayment(again)
          yield* settlement.makePayment(payment(fresh.id, "5.00"))

          // The first payment after a change waits, also when a second person confirmed the account.
          const second = yield* addAccount(changed.id, "333")
          yield* confirm(changed.id, second.id)
          const moved = payment(changed.id, "20.00")
          const looked = (yield* ask(moved)).approval!
          assert.deepStrictEqual(looked.measures, { payee: "known", bank_account: "changed" })
          yield* decide(clerk, looked.id, "approve")
          yield* settlement.makePayment(moved)
          yield* settlement.makePayment(payment(changed.id, "20.00"))

          // An advance for a purchase order follows the same policy.
          const service = yield* products.createProduct({
            ...scope,
            code: "JASA",
            name: "Jasa",
            type: "service",
          })

          const account = yield* procurement.createSupplierAccount({
            ...scope,
            supplierRelationshipId: known.relationshipId,
          })

          yield* purchasing.setSupplierPrice({
            ...scope,
            supplierAccountId: account.id,
            productId: service.id,
            currency: "IDR",
            unitPrice: "5000.00",
          })

          const { purchaseOrderId } = yield* purchasing.draftPurchaseOrder({
            ...scope,
            supplierAccountId: account.id,
            currency: "IDR",
            lines: [{ productId: service.id, quantity: "1" }],
          })

          yield* purchasing.releasePurchaseOrder({
            ...scope,
            purchaseOrderId,
            idempotencyKey: "release",
          })

          const advance = {
            ...scope,
            orderId: purchaseOrderId,
            paymentId: uuidv7(),
            paymentDate: day,
            amount: "2500.00",
          }

          assert.strictEqual(
            yield* refusal(advances.payForPurchaseOrder(advance)),
            "PaymentApprovalRequired",
          )
          assert.strictEqual(
            yield* refusal(
              advances.requestForPurchaseOrder({ ...advance, amount: "5000.01", reason: "DP" }),
            ),
            "AdvanceExceedsOrder",
          )

          const down = yield* advances.requestForPurchaseOrder({ ...advance, reason: "DP" })
          yield* decide(manager, down.approval!.id, "approve")
          assert.strictEqual((yield* advances.payForPurchaseOrder(advance)).purpose, "advance")

          const rewritten = yield* Effect.flip(
            Effect.tryPromise({
              try: () => client`update settlement.payment_requests set content = 'other'`,
              catch: (error) => error,
            }),
          )

          assert.strictEqual(postgresConstraint(rewritten), "settlement_payment_request_immutable")
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 180_000 },
)
