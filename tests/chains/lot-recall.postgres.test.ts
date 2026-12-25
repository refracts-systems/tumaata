import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as TestClock from "effect/testing/TestClock"

import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import {
  InventoryCapabilities,
  StockConditionService,
  StockKeepingService,
} from "../../erp/modules/inventory/mod.ts"
import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import { OrderToCashService } from "../../erp/modules/process/mod.ts"
import {
  ProcurementCapabilities,
  ProcurementService,
  PurchaseDocumentService,
} from "../../erp/modules/procurement/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import {
  SalesCapabilities,
  SalesDocumentService,
  SalesService,
} from "../../erp/modules/sales/mod.ts"
import { SituationsCapabilities, SituationsService } from "../../erp/modules/situations/mod.ts"
import { TaxCapabilities } from "../../erp/modules/tax/mod.ts"
import { runAllMigrations } from "../../erp/runtime/migrator/extensions.ts"
import { QualityCapabilities, RecallService } from "../../extensions/quality/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { qualityChainLayers } from "../support/quality-layers.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const manager = person("recall-manager")
/** Reads recalls and stock, but no sales documents. */

const keeper = person("recall-keeper")
/** May open recalls, but not hold stock. */

const clerk = person("recall-clerk")

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// [QC-RECALL-1] ADR-0230: a recall counts what movements and customers say.
it.effect.skipIf(databaseUrl === undefined)(
  "blocks recalled lots, follows what customers return and answer, and keeps its report",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runAllMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const [warehouse] = yield* Effect.promise(
          () => client<{ id: string }[]>`
            insert into inventory.warehouses (tenant_id, legal_entity_id, name)
            values (${tenantId}, ${legalEntityId}, 'Main') returning id
          `,
        )

        const granted = (who: typeof manager, capabilities: ReadonlyArray<string>) =>
          capabilities.map((capability) => ({
            userAccountId: who.userAccountId,
            tenantId,
            capability,
          }))

        const grants = [
          ...granted(
            manager,
            [
              AccountingCapabilities,
              InventoryCapabilities,
              PartyCapabilities,
              ProcurementCapabilities,
              ProductCapabilities,
              QualityCapabilities,
              SalesCapabilities,
              SituationsCapabilities,
              TaxCapabilities,
            ].flatMap((capabilities) => Object.values(capabilities)),
          ),
          ...granted(keeper, [InventoryCapabilities.stockRead, QualityCapabilities.recallRead]),
          ...granted(clerk, [
            InventoryCapabilities.stockRead,
            QualityCapabilities.recallOpen,
            QualityCapabilities.recallRead,
          ]),
        ]

        yield* Effect.gen(function* () {
          const party = yield* PartyService
          const stock = yield* StockKeepingService
          const procurement = yield* ProcurementService
          const purchasing = yield* PurchaseDocumentService
          const salesDocuments = yield* SalesDocumentService
          const sales = yield* SalesService
          const orderToCash = yield* OrderToCashService
          const recalls = yield* RecallService
          const scope = { principal: manager, tenantId }

          yield* TestClock.setTime(Date.parse("2026-10-01T03:00:00.000Z"))

          yield* (yield* GeneralLedgerService).applyChartTemplate({
            ...scope,
            legalEntityId,
            template: "neutral_trading",
          })

          const milk = yield* (yield* ProductService).createProduct({
            ...scope,
            code: "MILK",
            name: "Milk",
            type: "stockable",
          })

          yield* stock.registerProductItem({ ...scope, productId: milk.id, tracking: "lot" })

          const relate = (name: string, kind: "supplier" | "customer") =>
            Effect.gen(function* () {
              const { id } = yield* party.create({ ...scope, kind: "organization", name })
              yield* party.assignRole({ ...scope, partyId: id, role: kind })

              const relationship = yield* party.createRelationship({
                ...scope,
                partyId: id,
                legalEntityId,
                kind,
              })

              return { partyId: id, relationshipId: relationship.id }
            })

          // ---- Twelve units arrive in two lots.
          const vendor = yield* relate("PT Pemasok", "supplier")

          const supplier = yield* procurement.createSupplierAccount({
            ...scope,
            supplierRelationshipId: vendor.relationshipId,
          })

          yield* purchasing.setSupplierPrice({
            ...scope,
            supplierAccountId: supplier.id,
            productId: milk.id,
            currency: "IDR",
            unitPrice: "10.00",
          })

          const { purchaseOrderId } = yield* purchasing.draftPurchaseOrder({
            ...scope,
            supplierAccountId: supplier.id,
            currency: "IDR",
            lines: [{ productId: milk.id, quantity: "12" }],
          })

          const released = yield* purchasing.releasePurchaseOrder({
            ...scope,
            purchaseOrderId,
            idempotencyKey: `release-${purchaseOrderId}`,
          })

          yield* purchasing.receiveValued({
            ...scope,
            purchaseOrderId,
            warehouseId: warehouse!.id,
            receiptDate: "2026-10-02",
            lines: [
              {
                purchaseOrderLineId: released.lines[0]!.purchaseOrderLineId,
                quantity: "12",
                identity: {
                  lots: [
                    { code: "L1", quantity: "10" },
                    { code: "L2", quantity: "2" },
                  ],
                },
              },
            ],
          })

          // ---- Two customers buy some of the first lot.
          const sell = (name: string, quantity: string) =>
            Effect.gen(function* () {
              const { partyId, relationshipId } = yield* relate(name, "customer")

              const customer = yield* salesDocuments.createPartyCustomer({
                ...scope,
                partyRelationshipId: relationshipId,
                email: `${partyId}@pembeli.test`,
              })

              const { id: orderId } = yield* sales.createOrder({
                ...scope,
                customerId: customer.id,
                currency: "IDR",
                lines: [{ itemId: milk.id, quantity, unitPrice: "20.00" }],
              })

              yield* sales.confirmOrder({
                ...scope,
                orderId,
                commandId: uuidv7(),
                correlationId: uuidv7(),
                idempotencyKey: `confirm-${orderId}`,
              })

              const { lines } = yield* salesDocuments.getFulfillment({ ...scope, orderId })
              const { orderLineId } = lines[0]!

              const { delivery } = yield* orderToCash.deliverOrder({
                ...scope,
                orderId,
                warehouseId: warehouse!.id,
                deliveryDate: "2026-10-05",
                lines: [{ orderLineId, quantity, identity: { lots: [{ code: "L1", quantity }] } }],
              })

              return { partyId, deliveryId: delivery.id, orderLineId }
            })

          const big = yield* sell("PT Besar", "5")
          const small = yield* sell("PT Kecil", "2")
          const first = { itemId: milk.id, lot: "L1" }

          const opening = {
            ...scope,
            recallId: uuidv7(),
            legalEntityId,
            origin: "supplier",
            reference: "PMS-77",
            reason: "Segel kemasan rusak",
            lots: [first],
          } as const

          // ---- The right to open a recall does not hold stock.
          assert.strictEqual(
            yield* refusal(recalls.open({ ...opening, principal: clerk })),
            "AuthorizationDenied",
          )
          assert.deepStrictEqual(yield* recalls.list(scope), [])

          // ---- Opened twice with one id, it is one recall, and its lot is blocked everywhere.
          const recall = yield* recalls.open(opening)
          assert.deepStrictEqual(yield* recalls.open(opening), recall)
          assert.match(recall.number, /^RC\//)
          assert.deepStrictEqual([recall.status, recall.lots], ["open", [first]])

          const recallId = recall.id

          const report = (principal = manager) =>
            Effect.map(recalls.get({ principal, tenantId, recallId }), (detail) => detail.report)

          const expectedOf = (partyId: string) =>
            Effect.map(
              report(),
              ({ customers }) =>
                customers.find((customer) => customer.partyId === partyId)?.lots[0]?.expected,
            )

          const opened = yield* report()

          assert.deepStrictEqual(
            opened.lots.map(({ onHand, onHold, delivered, expected, incomplete }) => ({
              onHand,
              onHold,
              delivered,
              expected,
              incomplete,
            })),
            [{ onHand: "3", onHold: "3", delivered: "7", expected: "7", incomplete: false }],
          )
          assert.deepStrictEqual(
            opened.customers.map(({ partyId, notifiedOn }) => [partyId, notifiedOn]),
            [
              [big.partyId, null],
              [small.partyId, null],
            ],
          )
          assert.isFalse(opened.complete)

          // ---- The investigation finds another lot, which nobody bought.
          const second = { itemId: milk.id, lot: "L2" }

          const widened = yield* recalls.addLots({
            ...scope,
            recallId,
            reason: "Mesin yang sama",
            lots: [second],
          })

          assert.deepStrictEqual(widened.lots, [first, second])
          assert.strictEqual((yield* report()).lots[1]?.onHold, "2")

          // ---- Who was told, and what they said.
          const contact = (
            partyId: string,
            change: Partial<Parameters<typeof recalls.recordContact>[0]>,
          ) =>
            recalls.recordContact({
              ...scope,
              recallId,
              contactId: uuidv7(),
              partyId,
              kind: "notified",
              method: "phone",
              person: "Ibu Sari",
              happenedOn: "2026-10-06",
              ...change,
            })

          const units = (held: string, gone: string, lot = first) => ({
            answers: [{ ...lot, held, gone }],
          })

          const repeated = { contactId: uuidv7() }
          const told = yield* contact(big.partyId, repeated)
          assert.deepStrictEqual(yield* contact(big.partyId, repeated), told)

          assert.strictEqual(yield* refusal(contact(uuidv7(), {})), "RecallContactRefused")
          assert.strictEqual(
            yield* refusal(contact(big.partyId, units("1", "0"))),
            "RecallContactRefused",
          )
          assert.strictEqual(
            yield* refusal(contact(big.partyId, { kind: "answered" })),
            "RecallContactRefused",
          )
          assert.strictEqual(
            yield* refusal(
              contact(big.partyId, {
                kind: "answered",
                ...units("1", "0", { itemId: milk.id, lot: "L9" }),
              }),
            ),
            "RecallContactRefused",
          )

          // ---- [QC-RECALL-2] A week without news is told, and a contact ends it.
          const situations = yield* SituationsService

          const quietAfter = Effect.fnUntraced(function* (days: number) {
            const at = new Date(Date.parse(told.recordedAt) + days * 86_400_000 + 60_000)
            yield* situations.detect({ ...scope, legalEntityId, at: at.toISOString() })
            const open = yield* situations.list({ ...scope, status: "open" })

            return open.flatMap(({ type, subjectId, severity }) =>
              type === "recall_quiet" ? [[subjectId, severity]] : [],
            )
          })

          assert.deepStrictEqual(yield* quietAfter(6), [])
          assert.deepStrictEqual(yield* quietAfter(7), [[recallId, "medium"]])
          assert.deepStrictEqual(yield* quietAfter(14), [[recallId, "high"]])
          assert.deepStrictEqual(yield* quietAfter(6), [])

          // A later answer replaces the first: two units were used, not three.
          yield* contact(big.partyId, { kind: "answered", ...units("2", "3") })
          assert.strictEqual(yield* expectedOf(big.partyId), "2")

          yield* contact(big.partyId, {
            kind: "answered",
            happenedOn: "2026-10-07",
            ...units("3", "2"),
          })
          assert.strictEqual(yield* expectedOf(big.partyId), "3")

          // ---- What comes back counts from its receipt, and nobody types it in here.
          const back = yield* salesDocuments.requestReturn({
            ...scope,
            deliveryId: big.deliveryId,
            origin: "customer",
            requestedOn: "2026-10-08",
            reason: "Penarikan",
            lines: [
              {
                orderLineId: big.orderLineId,
                quantity: "3",
                goodsBack: true,
                resolution: "credit",
              },
            ],
          })

          yield* salesDocuments.acceptReturn({ ...scope, today: "2026-10-08", returnId: back.id })

          yield* orderToCash.receiveReturn({
            ...scope,
            returnId: back.id,
            receiptId: uuidv7(),
            warehouseId: warehouse!.id,
            receivedOn: "2026-10-08",
            lines: [
              {
                orderLineId: big.orderLineId,
                quantity: "3",
                identity: { lots: [{ code: "L1", quantity: "3" }] },
              },
            ],
          })

          const halfway = yield* report()

          assert.deepStrictEqual(halfway.counts, { customers: 2, notified: 1, answered: 1 })
          assert.deepStrictEqual(
            halfway.customers.map(({ partyId, notifiedOn, answeredOn, lots }) => [
              partyId,
              notifiedOn,
              answeredOn,
              lots[0]?.expected,
              lots[0]?.returned,
            ]),
            [
              [small.partyId, null, null, "2", "0"],
              [big.partyId, "2026-10-06", "2026-10-07", "0", "3"],
            ],
          )

          // ---- A reader without sales sees the lot, and that customers are missing.
          const limited = yield* report(keeper)
          assert.deepStrictEqual(limited.customers, [])
          assert.isTrue(limited.lots[0]?.incomplete)
          assert.isFalse(limited.complete)
          assert.strictEqual(
            yield* refusal(recalls.close({ principal: keeper, tenantId, recallId })),
            "AuthorizationDenied",
          )

          // ---- Something is open, so its end needs a reason. The report stays as it was.
          assert.strictEqual(
            yield* refusal(recalls.close({ ...scope, recallId })),
            "RecallStillOpen",
          )

          const closed = yield* recalls.close({
            ...scope,
            recallId,
            note: "PT Kecil sudah tutup",
          })

          assert.deepStrictEqual(
            [closed.recall.status, closed.recall.closingNote],
            ["closed", "PT Kecil sudah tutup"],
          )
          assert.deepStrictEqual(closed.report, halfway)

          assert.strictEqual(yield* refusal(contact(small.partyId, {})), "RecallClosed")
          assert.strictEqual(
            yield* refusal(
              recalls.addLots({ ...scope, recallId, reason: "Terlambat", lots: [second] }),
            ),
            "RecallClosed",
          )

          // Closing released nothing; releasing later changes no report.
          const held = yield* (yield* StockConditionService).releaseLot({
            ...scope,
            itemId: milk.id,
            lot: "L2",
            reason: "Uji ulang baik",
          })

          assert.isNotNull(held)
          assert.deepStrictEqual(yield* report(), halfway)

          assert.deepStrictEqual(yield* recalls.list({ ...scope, status: "open" }), [])
          assert.deepStrictEqual(
            (yield* recalls.list({ ...scope, status: "closed" })).map(({ id }) => id),
            [recallId],
          )
          assert.strictEqual(
            yield* refusal(recalls.get({ ...scope, recallId: uuidv7() })),
            "RecallNotFound",
          )

          // ---- With nothing expected back, no note is needed.
          const quiet = yield* recalls.open({
            ...opening,
            recallId: uuidv7(),
            origin: "company",
            lots: [second],
          })

          const ended = yield* recalls.close({ ...scope, recallId: quiet.id })
          assert.isTrue(ended.report.complete)
          assert.isNull(ended.recall.closingNote)
        }).pipe(Effect.provide(qualityChainLayers(client, grants)))
      }),
    ),
  { timeout: 300_000 },
)
