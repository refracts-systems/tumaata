import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { AccountingCapabilities } from "../../erp/modules/accounting/mod.ts"
import {
  BillingCapabilities,
  BillingService,
  MissingGoodsSubject,
} from "../../erp/modules/billing/mod.ts"
import { InventoryCapabilities } from "../../erp/modules/inventory/mod.ts"
import { PartyCapabilities } from "../../erp/modules/party/mod.ts"
import { ProcurementCapabilities } from "../../erp/modules/procurement/mod.ts"
import { ProductCapabilities } from "../../erp/modules/product/mod.ts"
import { TaxCapabilities, TaxService } from "../../erp/modules/tax/mod.ts"
import {
  LocalizationIdCapabilities,
  LocalizationIdService,
} from "../../extensions/localization_id/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { ApprovalCapabilities, ApprovalService } from "../../framework/modules/approvals/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { postgresConstraint } from "../support/postgres-error.ts"
import { purchasingFixture } from "../support/purchasing-fixture.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const clerk = person("payables")
const manager = person("finance-manager")
const tenth = "2026-12-10"
const day = "2026-12-20"

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

const capabilities = [
  AccountingCapabilities,
  ApprovalCapabilities,
  BillingCapabilities,
  InventoryCapabilities,
  PartyCapabilities,
  ProcurementCapabilities,
  ProductCapabilities,
  TaxCapabilities,
].flatMap((owner) => Object.values(owner))

// [BIL-MISSING-1] [BIL-MISSING-2] ADR-0263
it.effect.skipIf(databaseUrl === undefined)(
  "clears goods that were billed and never came as a claim or a loss, and puts them back when they are explained",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)
        const scope = { principal: clerk, tenantId }

        const grants = [clerk, manager].flatMap(({ userAccountId }) =>
          capabilities.map((capability) => ({ userAccountId, tenantId, capability })),
        )

        yield* Effect.gen(function* () {
          const approvals = yield* ApprovalService
          const billing = yield* BillingService
          const tax = yield* TaxService
          const { supplier, order, balance } = yield* purchasingFixture(scope, legalEntityId)
          const vendor = yield* supplier("PT Pemasok")

          const vat = yield* tax.createTaxCode({
            ...scope,
            code: "IN11",
            name: "PPN 11%",
            rate: "11",
            direction: "purchase",
          })

          /** Goods received not invoiced, what the supplier owes, and what is lost. */
          const books = Effect.all([
            balance("goods_received_not_invoiced", "2026-12-31"),
            balance("supplier_claim", "2026-12-31"),
            balance("goods_not_received", "2026-12-31"),
          ])

          const open = billing
            .listMissingGoods({ ...scope, legalEntityId })
            .pipe(
              Effect.map((lines) =>
                lines.map(({ purchaseOrderId, missing, value }) => [
                  purchaseOrderId,
                  missing,
                  value,
                ]),
              ),
            )

          const first = yield* order(vendor.accountId, { quantity: "10", taxCodeId: vat.id })
          yield* first.receive("4", tenth)
          const bill = yield* first.bill("INV-1", { quantity: "10", unitPrice: "101.00" }, tenth)

          // An order that came in full, and one that nobody billed, are not on the list.
          const whole = yield* order(vendor.accountId, { quantity: "3" })
          yield* whole.receive("3", tenth)
          yield* whole.bill("INV-2", { quantity: "3" }, tenth)
          const unbilled = yield* order(vendor.accountId, { quantity: "3" })
          yield* unbilled.receive("1", tenth)

          const [line, ...others] = yield* billing.listMissingGoods({ ...scope, legalEntityId })
          assert.lengthOf(others, 0)
          assert.deepInclude(line, {
            purchaseOrderId: first.purchaseOrderId,
            billed: "10",
            here: "4",
            missing: "6",
            unitPrice: "100.00",
            value: "600.00",
            // 11 percent of six units at the billed price of 101.00.
            inputTax: "66.66",
            inputTaxOutcomes: { claim: "review", loss: "review" },
            since: tenth,
            bills: [
              {
                invoiceId: bill.id,
                number: bill.number,
                supplierReference: "INV-1",
                openAmount: "1121.10",
              },
            ],
          })
          assert.deepStrictEqual(yield* books, ["500.00", "0.00", "0.00"])

          const asking = (outcome: "claim" | "loss", quantity: string, from = first) => ({
            ...scope,
            clearingId: uuidv7(),
            purchaseOrderId: from.purchaseOrderId,
            outcome,
            reason: "Kapal tenggelam",
            lines: [{ purchaseOrderLineId: from.purchaseOrderLineId, quantity }],
          })

          // Nobody clears anything alone, so without a policy it stops here.
          assert.strictEqual(
            yield* refusal(billing.requestMissingGoods(asking("claim", "6"))),
            "MissingGoodsPolicyMissing",
          )
          yield* approvals.configurePolicy({
            reason: "Agreed with finance",
            ...scope,
            subjectType: MissingGoodsSubject.subjectType,
            threshold: "0.00",
            approverCapability: BillingCapabilities.missingGoodsApprove,
          })
          assert.strictEqual(
            yield* refusal(billing.requestMissingGoods(asking("claim", "7"))),
            "GoodsNotMissing",
          )
          assert.strictEqual(
            yield* refusal(billing.requestMissingGoods(asking("loss", "1", whole))),
            "GoodsNotMissing",
          )

          const claim = asking("claim", "4")
          const asked = yield* billing.requestMissingGoods(claim)
          assert.deepInclude(asked, {
            value: "400.00",
            inputTax: "44.44",
            lostTax: "0.00",
            postingDate: null,
          })
          assert.deepStrictEqual(yield* billing.requestMissingGoods(claim), asked)
          assert.strictEqual(
            yield* refusal(billing.requestMissingGoods({ ...claim, outcome: "loss" })),
            "BillingDocumentIdInUse",
          )

          const clear = (clearingId: string) =>
            billing.clearMissingGoods({ ...scope, clearingId, postingDate: day })

          const decide = (requestId: string, principal = manager) =>
            approvals.decide({ principal, tenantId, requestId, decision: "approve" })

          assert.strictEqual(
            yield* refusal(clear(claim.clearingId)),
            "MissingGoodsApprovalRequired",
          )
          assert.strictEqual(
            yield* refusal(decide(asked.approval!.requestId, clerk)),
            "SelfApprovalForbidden",
          )
          yield* decide(asked.approval!.requestId)

          const undo = approvals.takeBackDecision({
            principal: manager,
            tenantId,
            requestId: asked.approval!.requestId,
          })

          yield* undo
          assert.strictEqual(
            yield* refusal(clear(claim.clearingId)),
            "MissingGoodsApprovalRequired",
          )
          yield* decide(asked.approval!.requestId)
          assert.deepStrictEqual(yield* books, ["500.00", "0.00", "0.00"])

          const cleared = yield* clear(claim.clearingId)
          assert.deepStrictEqual(yield* clear(claim.clearingId), cleared)
          assert.strictEqual(yield* refusal(undo), "ApprovalDecisionUsed")
          assert.strictEqual(cleared.postingDate, day)
          assert.deepStrictEqual(yield* books, ["100.00", "400.00", "0.00"])
          assert.deepStrictEqual(yield* open, [[first.purchaseOrderId, "2", "200.00"]])

          const settled = Effect.fnUntraced(function* (outcome: "claim" | "loss", units: string) {
            const request = asking(outcome, units)
            const { approval } = yield* billing.requestMissingGoods(request)
            yield* decide(approval!.requestId)

            return yield* clear(request.clearingId)
          })

          const loss = yield* settled("loss", "2")
          assert.deepStrictEqual(yield* books, ["-100.00", "400.00", "200.00"])
          assert.deepStrictEqual(yield* open, [])

          // Three units come after all: the newest decision gives way first, and the receipt posts as usual.
          yield* first.receive("3", "2026-12-22")
          assert.deepStrictEqual(yield* books, ["-100.00", "300.00", "0.00"])

          const left = billing
            .listMissingGoodsClearings({ ...scope, legalEntityId })
            .pipe(Effect.map((all) => all.map(({ id, lines }) => [id, lines[0]!.left])))

          assert.deepStrictEqual(yield* left, [
            [loss.id, "0"],
            [claim.clearingId, "3"],
          ])

          // The supplier credits two of them: the credit note takes the place of the claim.
          yield* billing.creditInvoice({
            ...scope,
            invoiceId: bill.id,
            creditDate: "2026-12-23",
            lines: [{ invoiceLineId: bill.lines[0]!.id, quantity: "2" }],
          })
          assert.deepStrictEqual(yield* books, ["-100.00", "100.00", "0.00"])
          assert.deepStrictEqual(yield* open, [])

          // The supplier refuses the rest, so somebody takes the claim back and calls it a loss.
          const takeBack = {
            ...scope,
            clearingId: claim.clearingId,
            postingDate: "2026-12-24",
            reason: "Pemasok menolak",
          }

          yield* billing.takeBackMissingGoods(takeBack)
          yield* billing.takeBackMissingGoods(takeBack)
          assert.deepStrictEqual(yield* books, ["0.00", "0.00", "0.00"])
          assert.deepStrictEqual(yield* open, [[first.purchaseOrderId, "1", "100.00"]])

          // Goods that come while a request waits close it: nobody decides for nothing.
          const late = asking("loss", "1")
          const waiting = yield* billing.requestMissingGoods(late)
          yield* first.receive("1", "2026-12-26")
          assert.strictEqual(
            yield* refusal(decide(waiting.approval!.requestId)),
            "ApprovalAlreadyDecided",
          )
          assert.strictEqual(yield* refusal(clear(late.clearingId)), "MissingGoodsApprovalRequired")
          assert.deepStrictEqual(yield* books, ["-100.00", "0.00", "0.00"])

          for (const change of [
            () => client`update billing.missing_goods_clearings set value = 1`,
            () => client`delete from billing.missing_goods_clearing_lines`,
            () => client`update billing.missing_goods_undoings set quantity = 1`,
          ]) {
            const refused = yield* Effect.flip(
              Effect.tryPromise({ try: change, catch: (error) => error }),
            )

            assert.strictEqual(postgresConstraint(refused), "billing_missing_goods_immutable")
          }
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 180_000 },
)

// [TAX-SUPPLY-1] [BIL-MISSING-3] [LID-TAX-2] ADR-0265
it.effect.skipIf(databaseUrl === undefined)(
  "lets the tax code decide whether input tax is lost with goods that never came",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)
        const scope = { principal: clerk, tenantId }

        const grants = [clerk, manager].flatMap(({ userAccountId }) =>
          [...capabilities, ...Object.values(LocalizationIdCapabilities)].map((capability) => ({
            userAccountId,
            tenantId,
            capability,
          })),
        )

        yield* Effect.gen(function* () {
          const approvals = yield* ApprovalService
          const billing = yield* BillingService
          const localization = yield* LocalizationIdService
          const tax = yield* TaxService
          const { supplier, order, balance } = yield* purchasingFixture(scope, legalEntityId)
          const vendor = yield* supplier("PT Pemasok")

          // Indonesia says it with its own codes; any other country says it on a code, without a localization.
          yield* localization.setup({ ...scope, legalEntityId })
          const codes = yield* tax.listTaxCodes({ ...scope, direction: "purchase" })
          const ppn = codes.find(({ code }) => code === "PPN_MASUKAN_11")!
          assert.strictEqual(ppn.undelivered, "falls_away")

          const vat = yield* tax.createTaxCode({
            ...scope,
            code: "VAT20",
            name: "VAT 20%",
            rate: "20",
            direction: "purchase",
          })

          assert.strictEqual(vat.undelivered, "review")
          assert.strictEqual(
            (yield* tax.setUndeliveredTax({
              ...scope,
              taxCodeId: vat.id,
              undelivered: "stays",
            })).undelivered,
            "stays",
          )
          assert.strictEqual(
            yield* refusal(
              tax.setUndeliveredTax({
                ...scope,
                taxCodeId: (yield* tax.listTaxCodes({ ...scope, direction: "sales" }))[0]!.id,
                undelivered: "stays",
              }),
            ),
            "TaxCodeNotFound",
          )
          assert.strictEqual(
            yield* refusal(
              tax.createTaxCode({
                ...scope,
                code: "OUT",
                name: "Out",
                rate: "1",
                direction: "sales",
                undelivered: "stays",
              }),
            ),
            "SchemaError",
          )

          yield* approvals.configurePolicy({
            reason: "Agreed with finance",
            ...scope,
            subjectType: MissingGoodsSubject.subjectType,
            threshold: "0.00",
            approverCapability: BillingCapabilities.missingGoodsApprove,
          })

          /** Goods received not invoiced, what the supplier owes, what is lost, and input tax. */
          const books = Effect.all([
            balance("goods_received_not_invoiced", "2026-12-31"),
            balance("supplier_claim", "2026-12-31"),
            balance("goods_not_received", "2026-12-31"),
            balance("input_tax", "2026-12-31"),
          ])

          const outcomes = billing
            .listMissingGoods({ ...scope, legalEntityId })
            .pipe(
              Effect.map((lines) =>
                lines.map(({ missing, inputTax, inputTaxOutcomes }) => [
                  missing,
                  inputTax,
                  inputTaxOutcomes,
                ]),
              ),
            )

          const settled = Effect.fnUntraced(function* (
            from: { readonly purchaseOrderId: string; readonly purchaseOrderLineId: string },
            outcome: "claim" | "loss",
            quantity: string,
          ) {
            const { id, approval } = yield* billing.requestMissingGoods({
              ...scope,
              clearingId: uuidv7(),
              purchaseOrderId: from.purchaseOrderId,
              outcome,
              reason: "Tidak pernah datang",
              lines: [{ purchaseOrderLineId: from.purchaseOrderLineId, quantity }],
            })

            yield* approvals.decide({
              principal: manager,
              tenantId,
              requestId: approval!.requestId,
              decision: "approve",
            })

            return yield* billing.clearMissingGoods({ ...scope, clearingId: id, postingDate: day })
          })

          const billsOf = (clearingId: string) =>
            billing
              .getMissingGoodsClearing({ ...scope, clearingId })
              .pipe(
                Effect.map(({ bills }) =>
                  bills.map(({ billDate, quantity, left, inputTax, inputTaxOutcome }) => [
                    billDate,
                    quantity,
                    left,
                    inputTax,
                    inputTaxOutcome,
                  ]),
                ),
              )

          // Three units came, two of the first bill and three of the second did not.
          const first = yield* order(vendor.accountId, { quantity: "8", taxCodeId: ppn.id })
          yield* first.receive("3", tenth)
          yield* first.bill("INV-1", { quantity: "5" }, tenth)
          const second = yield* first.bill("INV-2", { quantity: "3" }, "2026-12-15")
          assert.deepStrictEqual(yield* outcomes, [
            ["5", "55.00", { claim: "awaits_document", loss: "lost" }],
          ])
          assert.deepStrictEqual(yield* books, ["500.00", "0.00", "0.00", "88.00"])

          // A claim keeps the tax until the supplier changes its document; a loss takes the tax with it.
          const claim = yield* settled(first, "claim", "1")
          assert.strictEqual(claim.lostTax, "0.00")
          assert.deepStrictEqual(yield* books, ["400.00", "100.00", "0.00", "88.00"])
          const loss = yield* settled(first, "loss", "4")
          assert.deepInclude(loss, { value: "400.00", inputTax: "44.00", lostTax: "44.00" })
          assert.deepStrictEqual(yield* books, ["0.00", "100.00", "444.00", "44.00"])
          assert.deepStrictEqual(yield* billsOf(claim.id), [
            [tenth, "1", "1", "11.00", "awaits_document"],
          ])
          assert.deepStrictEqual(yield* billsOf(loss.id), [
            [tenth, "1", "1", "11.00", "lost"],
            ["2026-12-15", "3", "3", "33.00", "lost"],
          ])

          // A unit that comes gives its tax back, on the oldest bill, because that one was short first.
          yield* first.receive("1", "2026-12-22")
          assert.deepStrictEqual(yield* books, ["0.00", "100.00", "333.00", "55.00"])
          assert.deepStrictEqual((yield* billsOf(loss.id))[0]!.slice(1, 4), ["1", "0", "11.00"])

          // The supplier credits a unit of the second bill: its own credit note takes the tax back, once.
          yield* billing.creditInvoice({
            ...scope,
            invoiceId: second.id,
            creditDate: "2026-12-23",
            lines: [{ invoiceLineId: second.lines[0]!.id, quantity: "1" }],
          })
          assert.deepStrictEqual(yield* books, ["0.00", "100.00", "222.00", "55.00"])
          assert.deepStrictEqual((yield* billsOf(loss.id))[1]!.slice(1, 4), ["3", "2", "33.00"])

          // The supplier refuses the claim, so it is taken back and becomes a loss with its tax.
          yield* billing.takeBackMissingGoods({
            ...scope,
            clearingId: claim.id,
            postingDate: "2026-12-24",
            reason: "Pemasok menolak",
          })
          assert.deepStrictEqual(yield* outcomes, [
            ["1", "11.00", { claim: "awaits_document", loss: "lost" }],
          ])
          yield* settled(first, "loss", "1")
          assert.deepStrictEqual(yield* books, ["0.00", "0.00", "333.00", "44.00"])

          // Where the law lets the deduction stay, a loss is only the value of the goods.
          const abroad = yield* order(vendor.accountId, { quantity: "2", taxCodeId: vat.id })
          yield* abroad.bill("INV-3", { quantity: "2" }, tenth)
          assert.deepStrictEqual(yield* outcomes, [
            ["2", "40.00", { claim: "stays", loss: "stays" }],
          ])
          assert.strictEqual((yield* settled(abroad, "loss", "2")).lostTax, "0.00")
          assert.deepStrictEqual(yield* books, ["0.00", "0.00", "533.00", "84.00"])

          // A later change of the code does not change what was decided.
          yield* tax.setUndeliveredTax({ ...scope, taxCodeId: ppn.id, undelivered: "review" })
          assert.strictEqual((yield* billsOf(loss.id))[1]![4], "lost")

          for (const change of [
            () => client`update billing.missing_goods_clearing_bills set input_tax = 1`,
            () => client`delete from billing.missing_goods_undoing_bills`,
          ]) {
            const refused = yield* Effect.flip(
              Effect.tryPromise({ try: change, catch: (error) => error }),
            )

            assert.strictEqual(postgresConstraint(refused), "billing_missing_goods_immutable")
          }
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 180_000 },
)
