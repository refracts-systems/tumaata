import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import { InventoryCapabilities, InventoryService } from "../../erp/modules/inventory/mod.ts"
import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import {
  ProcurementCapabilities,
  ProcurementService,
  PurchaseDocumentService,
} from "../../erp/modules/procurement/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import { SituationsCapabilities, SituationsService } from "../../erp/modules/situations/mod.ts"
import { TaxCapabilities } from "../../erp/modules/tax/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { postgresConstraint } from "../support/postgres-error.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const buyer = person("buyer")
const reader = person("reader")

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// [PRC-DATE-1] [PRC-REST-1] ADR-0221, ADR-0222: the day we asked for counts until the supplier promises one.
it.effect.skipIf(databaseUrl === undefined)(
  "expects goods on the day that was asked for, then on the promised day, and tells when they are late",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const grants = [
          ...[
            AccountingCapabilities,
            InventoryCapabilities,
            PartyCapabilities,
            ProcurementCapabilities,
            ProductCapabilities,
            SituationsCapabilities,
            TaxCapabilities,
          ]
            .flatMap((owner) => Object.values(owner))
            .map((capability) => ({ userAccountId: buyer.userAccountId, tenantId, capability })),
          {
            userAccountId: reader.userAccountId,
            tenantId,
            capability: ProcurementCapabilities.purchaseOrderRead,
          },
        ]

        yield* Effect.gen(function* () {
          const scope = { principal: buyer, tenantId }
          const reading = { principal: reader, tenantId }
          const ledger = yield* GeneralLedgerService
          const inventory = yield* InventoryService
          const party = yield* PartyService
          const products = yield* ProductService
          const procurement = yield* ProcurementService
          const purchases = yield* PurchaseDocumentService
          const situations = yield* SituationsService

          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })
          const main = yield* inventory.createWarehouse({ ...scope, legalEntityId, name: "Utama" })
          const vendor = yield* party.create({ ...scope, kind: "organization", name: "PT Pemasok" })
          yield* party.assignRole({ ...scope, partyId: vendor.id, role: "supplier" })

          const { id: supplierRelationshipId } = yield* party.createRelationship({
            ...scope,
            partyId: vendor.id,
            legalEntityId,
            kind: "supplier",
          })

          const supplier = yield* procurement.createSupplierAccount({
            ...scope,
            supplierRelationshipId,
          })

          const { id: productId } = yield* products.createProduct({
            ...scope,
            code: "CLEANING",
            name: "Jasa kebersihan",
            type: "service",
          })

          const { purchaseOrderId } = yield* purchases.draftPurchaseOrder({
            ...scope,
            supplierAccountId: supplier.id,
            currency: "IDR",
            lines: [{ productId, quantity: "5", unitPrice: "30.00" }],
          })

          const onOrder = { ...scope, purchaseOrderId }
          const asked = { ...onOrder, kind: "requested" as const, dueOn: "2026-12-10" }
          const promised = { ...onOrder, kind: "promised" as const }

          const due = (until: string) =>
            purchases
              .listDueArrivals({ ...reading, legalEntityId, until })
              .pipe(
                Effect.map((orders) =>
                  orders.flatMap(({ lines }) =>
                    lines.map(({ expectedOn, kind, open }) => [expectedOn, kind, open]),
                  ),
                ),
              )

          const { lines } = yield* purchases.recordPurchaseDate(asked)
          const { purchaseOrderLineId } = lines[0]!
          assert.deepStrictEqual(yield* due("2026-12-31"), [])
          yield* purchases.releasePurchaseOrder({ ...onOrder, idempotencyKey: "release" })

          assert.strictEqual(
            yield* refusal(purchases.closePurchaseRest({ ...onOrder, reason: "Batal" })),
            "PurchaseNothingReceived",
          )

          // ---- Without an answer of the supplier, our own day counts.
          assert.deepStrictEqual(yield* due("2026-12-10"), [["2026-12-10", "requested", "5"]])

          const lateOn = Effect.fnUntraced(function* (date: string) {
            yield* situations.detect({ ...scope, legalEntityId, at: `${date}T10:00:00.000Z` })
            const open = yield* situations.list({ ...scope, status: "open" })

            return open.flatMap(({ type, subjectId, severity }) =>
              type === "arrival_late" ? [[subjectId, severity]] : [],
            )
          })

          assert.deepStrictEqual(yield* lateOn("2026-12-10"), [])
          assert.deepStrictEqual(yield* lateOn("2026-12-11"), [[purchaseOrderId, "medium"]])

          // ---- The supplier promises a later day, which ends it, and then another one with a reason.
          yield* purchases.recordPurchaseDate({ ...promised, dueOn: "2026-12-15" })
          assert.deepStrictEqual(yield* lateOn("2026-12-12"), [])
          assert.strictEqual(
            yield* refusal(purchases.recordPurchaseDate({ ...promised, dueOn: "2026-12-18" })),
            "PurchaseDateReasonRequired",
          )
          assert.strictEqual(
            yield* refusal(
              purchases.recordPurchaseDate({
                ...promised,
                dueOn: "2026-12-18",
                purchaseOrderLineIds: [purchaseOrderId],
              }),
            ),
            "PurchaseOrderLineNotFound",
          )
          assert.strictEqual(
            yield* refusal(purchases.recordPurchaseDate({ ...asked, ...reading })),
            "AuthorizationDenied",
          )

          const { lines: kept } = yield* purchases.recordPurchaseDate({
            ...promised,
            dueOn: "2026-12-18",
            purchaseOrderLineIds: [purchaseOrderLineId],
            reason: "Truk rusak",
          })

          assert.deepStrictEqual(
            [kept[0]!.requestedOn, kept[0]!.promisedOn, kept[0]!.history.length],
            ["2026-12-10", "2026-12-18", 3],
          )
          assert.deepStrictEqual(
            (yield* purchases.getPurchaseDates({ ...reading, purchaseOrderId })).lines,
            kept,
          )

          // ---- Part of it came: the rest is still expected, and all of it ends the wait.
          const receive = (quantity: string) =>
            purchases.receiveValued({
              ...onOrder,
              warehouseId: main.id,
              receiptDate: "2026-12-18",
              lines: [{ purchaseOrderLineId, quantity }],
            })

          yield* receive("3")
          assert.deepStrictEqual(yield* due("2026-12-31"), [["2026-12-18", "promised", "2"]])
          assert.deepStrictEqual(yield* lateOn("2026-12-27"), [[purchaseOrderId, "high"]])
          yield* receive("1")

          // ---- The supplier will not send the last one: nobody waits for it, and it is not received.
          const rest = { ...onOrder, reason: "Pemasok kehabisan" }
          const { lines: closed } = yield* purchases.closePurchaseRest(rest)
          assert.deepStrictEqual(yield* purchases.closePurchaseRest(rest), {
            ...(yield* purchases.getMatching(onOrder)),
          })
          assert.deepStrictEqual(
            closed.map((line) => [line.ordered, line.received, line.closed]),
            [["5", "4", "1"]],
          )
          assert.strictEqual(yield* refusal(receive("1")), "PurchaseReceiptQuantityExceeded")
          assert.strictEqual(
            yield* refusal(procurement.cancelPurchaseOrder(onOrder)),
            "PurchaseOrderHasReceipts",
          )
          assert.deepStrictEqual(yield* due("2026-12-31"), [])
          assert.deepStrictEqual(yield* lateOn("2026-12-28"), [])

          // ---- [PRC-DATE-2] A supplier who kept the day beside the one above. The day counts on which the
          // goods came, not the day somebody recorded them.
          const kindly = yield* purchases.draftPurchaseOrder({
            ...scope,
            supplierAccountId: supplier.id,
            currency: "IDR",
            lines: [{ productId, quantity: "2", unitPrice: "30.00" }],
          })

          const onKindly = { ...scope, purchaseOrderId: kindly.purchaseOrderId }

          const dated = yield* purchases.recordPurchaseDate({
            ...promised,
            ...onKindly,
            dueOn: "2026-12-16",
          })

          yield* purchases.releasePurchaseOrder({ ...onKindly, idempotencyKey: "release-kindly" })

          const punctuality = purchases.arrivalPunctuality({
            ...reading,
            legalEntityId,
            from: "2026-12-01",
            to: "2026-12-31",
          })

          const before = yield* punctuality
          yield* purchases.receiveValued({
            ...onKindly,
            warehouseId: main.id,
            receiptDate: "2026-12-16",
            lines: [{ purchaseOrderLineId: dated.lines[0]!.purchaseOrderLineId, quantity: "2" }],
          })
          const after = yield* punctuality

          assert.deepStrictEqual(before.total, {
            lines: 2,
            onFirstDay: 0,
            onLastDay: 0,
            incomplete: 1,
            asked: 1,
            onAskedDay: 0,
            cancelled: 0,
          })
          assert.deepStrictEqual(after.suppliers, [
            {
              supplierAccountId: supplier.id,
              ...before.total,
              onFirstDay: 1,
              onLastDay: 1,
              incomplete: 0,
            },
          ])

          for (const table of ["purchase_order_line_dates", "purchase_order_line_closings"]) {
            const refused = yield* Effect.promise(() =>
              client.unsafe(`update procurement.${table} set reason = 'x'`).then(
                () => null,
                (failure: Error) => postgresConstraint(failure),
              ),
            )

            assert.strictEqual(refused, `${table}_immutable`)
          }
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 300_000 },
)
