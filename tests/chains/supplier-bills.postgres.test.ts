import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { AccountingCapabilities } from "../../erp/modules/accounting/mod.ts"
import {
  BillingCapabilities,
  BillingOpeningService,
  BillingService,
  SupplierInvoiceAlreadyBilled,
} from "../../erp/modules/billing/mod.ts"
import { InventoryCapabilities } from "../../erp/modules/inventory/mod.ts"
import { PartyCapabilities } from "../../erp/modules/party/mod.ts"
import { ProcurementCapabilities } from "../../erp/modules/procurement/mod.ts"
import { ProductCapabilities } from "../../erp/modules/product/mod.ts"
import { SettlementCapabilities } from "../../erp/modules/settlement/mod.ts"
import { TaxCapabilities } from "../../erp/modules/tax/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { ApprovalCapabilities } from "../../framework/modules/approvals/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { purchasingFixture } from "../support/purchasing-fixture.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const clerk = person("payables")
const manager = person("finance-manager")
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
  SettlementCapabilities,
  TaxCapabilities,
].flatMap((owner) => Object.values(owner))

const grantsIn = (tenantId: string) =>
  [clerk, manager].flatMap(({ userAccountId }) =>
    capabilities.map((capability) => ({ userAccountId, tenantId, capability })),
  )

// [BIL-BILL-4] ADR-0259
it.effect.skipIf(databaseUrl === undefined)(
  "refuses the same invoice number of a supplier until its bill is credited in full",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)
        const scope = { principal: clerk, tenantId }

        yield* Effect.gen(function* () {
          const billing = yield* BillingService
          const opening = yield* BillingOpeningService
          const { supplier, order } = yield* purchasingFixture(scope, legalEntityId)
          const one = yield* supplier("PT Satu")
          const two = yield* supplier("PT Dua")
          const first = yield* order(one.accountId, { quantity: "10" })
          const second = yield* order(one.accountId, { quantity: "10" })
          const other = yield* order(two.accountId, { quantity: "10" })
          yield* first.receive("10", day)
          yield* second.receive("10", day)
          yield* other.receive("10", day)

          const bill = yield* first.bill("Inv 2026/001", { quantity: "4" }, day)

          // Another order, another day, capital letters, and spaces make no difference.
          const twice = yield* Effect.flip(second.bill("INV2026/001 ", { quantity: "5" }, day))
          assert.instanceOf(twice, SupplierInvoiceAlreadyBilled)
          assert.deepInclude(twice, { billId: bill.id, number: bill.number })
          assert.strictEqual(
            (yield* billing.listDocuments({ ...scope, legalEntityId, partyId: one.partyId }))
              .length,
            1,
          )

          // Another supplier may use the number, and so may another number of this one.
          yield* other.bill("INV2026/001", { quantity: "5" }, day)
          yield* second.bill("INV2026/002", { quantity: "5" }, day)

          // Of two at once only one succeeds.
          const race = yield* Effect.all(
            [
              refusal(first.bill("INV-RACE", { quantity: "1" }, day)),
              refusal(second.bill("inv-race", { quantity: "1" }, day)),
            ],
            { concurrency: 2 },
          )

          assert.deepStrictEqual(race.toSorted(), [null, "SupplierInvoiceAlreadyBilled"].toSorted())

          // A credit of a part keeps the number; the rest frees it for the right bill.
          const credit = (quantity: string) =>
            billing.creditInvoice({
              ...scope,
              invoiceId: bill.id,
              creditDate: day,
              lines: [{ invoiceLineId: bill.lines[0]!.id, quantity }],
            })

          yield* credit("3")
          assert.strictEqual(
            yield* refusal(second.bill("INV2026/001", { quantity: "2" }, day)),
            "SupplierInvoiceAlreadyBilled",
          )
          yield* credit("1")
          yield* second.bill("INV2026/001", { quantity: "2" }, day)

          // The previous system has the same papers.
          const item = (number: string) => ({
            kind: "supplier_bill" as const,
            legalEntityId,
            partyId: one.partyId,
            number,
            invoiceDate: "2026-11-01",
            dueDate: "2026-12-01",
            openedOn: "2026-12-01",
            openAmount: "10.00",
            currency: "IDR",
          })

          const load = (number: string) =>
            opening.loadItem({ ...scope, invoiceId: uuidv7(), ...item(number) })

          assert.deepStrictEqual(
            yield* opening.checkItems({ ...scope, items: [item("inv2026/001"), item("LAMA-7")] }),
            ["already_loaded", null],
          )
          assert.strictEqual(yield* refusal(load("inv2026/001")), "OpeningItemAlreadyLoaded")
          yield* load("LAMA-7")
          assert.strictEqual(
            yield* refusal(second.bill("lama-7", { quantity: "1" }, day)),
            "SupplierInvoiceAlreadyBilled",
          )
        }).pipe(Effect.provide(erpChainLayers(client, grantsIn(tenantId))))
      }),
    ),
  { timeout: 120_000 },
)
