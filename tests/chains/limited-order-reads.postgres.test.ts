import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import { InventoryCapabilities, StockKeepingService } from "../../erp/modules/inventory/mod.ts"
import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import {
  ProcurementCapabilities,
  ProcurementService,
  PurchaseDocumentService,
  PurchaseLists,
} from "../../erp/modules/procurement/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import {
  CustomerGroupService,
  SalesCapabilities,
  SalesLists,
  SalesDocumentService,
  SalesService,
} from "../../erp/modules/sales/mod.ts"
import { TaxCapabilities } from "../../erp/modules/tax/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { ApprovalCapabilities } from "../../framework/modules/approvals/mod.ts"
import { AuthorizationCapabilities } from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const day = "2026-03-10"
const asOf = "2099-12-31"

type Read = Effect.Effect<unknown, { readonly _tag: string }>

/** What a read answers, or the tag it is refused with. */
const outcome = (read: Read) =>
  read.pipe(Effect.catch(({ _tag }): Effect.Effect<unknown> => Effect.succeed(_tag)))

/** The tag each read is refused with, or null for one that answers. */
const refusals = (reads: ReadonlyArray<Read>) =>
  Effect.forEach(reads, (read) =>
    Effect.match(read, { onSuccess: () => null, onFailure: ({ _tag }) => _tag }),
  )

type Identified = { readonly id: string }

const idsOf = <E>(read: Effect.Effect<ReadonlyArray<Identified>, E>) =>
  Effect.map(read, (rows) => rows.map(({ id }) => id).toSorted())

// ADR-0187. [SAL-READ-1] [PRC-READ-2]
it.effect.skipIf(databaseUrl === undefined)(
  "shows sales and purchase documents of one legal entity to a person limited to it",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, roles, tenantId, people, allow, as } = yield* accessFixture(client, [
          "admin",
          "clerk",
          "stranger",
        ])

        yield* allow(people.admin, [
          AuthorizationCapabilities.roleConfigure,
          AuthorizationCapabilities.roleAssign,
          ...Object.values(AccountingCapabilities),
          ...Object.values(ApprovalCapabilities),
          ...Object.values(InventoryCapabilities),
          ...Object.values(PartyCapabilities),
          ...Object.values(ProcurementCapabilities),
          ...Object.values(ProductCapabilities),
          ...Object.values(SalesCapabilities),
          ...Object.values(TaxCapabilities),
        ])
        // Parties are shared records, so their relationships need a tenant-wide grant of their own.
        yield* allow(people.clerk, [PartyCapabilities.partyRelationshipRead])
        yield* allow(people.stranger, [PartyCapabilities.partyRelationshipRead])

        const admin = as(people.admin)
        const clerk = as(people.clerk)

        const run = (statement: string) =>
          Effect.promise(async () => await client.unsafe(statement))

        yield* Effect.gen(function* () {
          const ledger = yield* GeneralLedgerService
          const party = yield* PartyService
          const products = yield* ProductService
          const stock = yield* StockKeepingService
          const sales = yield* SalesService
          const documents = yield* SalesDocumentService
          const groups = yield* CustomerGroupService
          const procurement = yield* ProcurementService
          const purchasing = yield* PurchaseDocumentService

          const widget = yield* products.createProduct({
            ...admin,
            code: "WIDGET",
            name: "Widget",
            type: "stockable",
          })

          yield* stock.registerProductItem({ ...admin, productId: widget.id })

          const orderFor = (customerId: string) =>
            sales.createOrder({
              ...admin,
              customerId,
              currency: "IDR",
              lines: [{ itemId: widget.id, quantity: "5", unitPrice: "10.00" }],
            })

          /** An entity with a document of each kind, drafts included. */
          const booksOf = Effect.fnUntraced(function* (name: string) {
            const { legalEntityId } = yield* Effect.promise(() =>
              seedLegalEntity(client, tenantId, name),
            )

            const [warehouse] = yield* Effect.promise(async () => {
              await client`
                insert into accounting.accounting_periods
                  (tenant_id, legal_entity_id, starts_on, ends_on)
                values (${tenantId}, ${legalEntityId}, '2026-01-01', '2026-12-31')`

              return await client<{ id: string }[]>`
                insert into inventory.warehouses (tenant_id, legal_entity_id, name)
                values (${tenantId}, ${legalEntityId}, ${name}) returning id`
            })

            const warehouseId = warehouse!.id
            yield* ledger.applyChartTemplate({
              ...admin,
              legalEntityId,
              template: "neutral_trading",
            })

            const relationshipAs = Effect.fnUntraced(function* (kind: "customer" | "supplier") {
              const partner = yield* party.create({
                ...admin,
                kind: "organization",
                name: `${name} ${kind}`,
              })

              yield* party.assignRole({ ...admin, partyId: partner.id, role: kind })

              return yield* party.createRelationship({
                ...admin,
                partyId: partner.id,
                legalEntityId,
                kind,
              })
            })

            const customer = yield* documents.createPartyCustomer({
              ...admin,
              partyRelationshipId: (yield* relationshipAs("customer")).id,
              email: `${legalEntityId}@buyer.test`,
            })

            const quotation = yield* documents.draftQuotation({
              ...admin,
              customerId: customer.id,
              today: day,
              validUntil: "2099-12-31",
              currency: "IDR",
              lines: [{ productId: widget.id, quantity: "1", listPrice: "7.00", taxCodeId: null }],
            })

            const sent = yield* documents.sendQuotation({ ...admin, quotationId: quotation.id })

            const plainQuotation = yield* sales.createQuotation({
              ...admin,
              customerId: customer.id,
              total: "3.00",
            })

            const draftOrder = yield* orderFor(customer.id)
            const { id: orderId } = yield* orderFor(customer.id)

            const confirmed = yield* sales.confirmOrder({
              ...admin,
              orderId,
              commandId: uuidv7(),
              correlationId: uuidv7(),
              idempotencyKey: orderId,
            })

            const { lines } = yield* documents.getFulfillment({ ...admin, orderId })

            const delivery = yield* documents.recordDelivery({
              ...admin,
              orderId,
              warehouseId,
              deliveryDate: day,
              lines: [{ orderLineId: lines[0]!.orderLineId, quantity: "2" }],
            })

            const supplier = yield* procurement.createSupplierAccount({
              ...admin,
              supplierRelationshipId: (yield* relationshipAs("supplier")).id,
            })

            yield* purchasing.setSupplierPrice({
              ...admin,
              supplierAccountId: supplier.id,
              productId: widget.id,
              currency: "IDR",
              unitPrice: "6.00",
            })

            const draftPurchase = () =>
              purchasing.draftPurchaseOrder({
                ...admin,
                supplierAccountId: supplier.id,
                currency: "IDR",
                lines: [{ productId: widget.id, quantity: "4" }],
              })

            const draftPurchaseOrder = yield* draftPurchase()
            const { purchaseOrderId } = yield* draftPurchase()

            const released = yield* purchasing.releasePurchaseOrder({
              ...admin,
              purchaseOrderId,
              idempotencyKey: purchaseOrderId,
            })

            const received = {
              ...admin,
              purchaseOrderId,
              warehouseId,
              lines: [
                { purchaseOrderLineId: released.lines[0]!.purchaseOrderLineId, quantity: "2" },
              ],
            }

            const receipt = yield* purchasing.receiveValued({ ...received, receiptDate: day })
            const returned = yield* purchasing.returnToSupplier({ ...received, returnDate: day })

            return {
              legalEntityId,
              customerId: customer.id,
              quotationId: quotation.id,
              quotationNumber: sent.number!,
              plainQuotationId: plainQuotation.id,
              draftOrderId: draftOrder.id,
              orderId,
              orderNumber: confirmed.number!,
              deliveryId: delivery.id,
              deliveryNumber: delivery.number,
              supplierAccountId: supplier.id,
              draftPurchaseOrderId: draftPurchaseOrder.purchaseOrderId,
              purchaseOrderId,
              receiptId: receipt.id,
              returnId: returned.id,
            }
          })

          const listed = yield* SalesLists
          const bought = yield* PurchaseLists

          const pagesOf = (legal: typeof admin & { readonly legalEntityId: string }) =>
            [
              listed.orders.list(legal),
              listed.quotations.list(legal),
              listed.deliveries.list(legal),
              bought.orders.list(legal),
              bought.receipts.list(legal),
            ] as const

          const here = yield* booksOf("PT Sini")
          const elsewhere = yield* booksOf("PT Sana")

          const role = yield* roles.create({
            ...admin,
            name: "Admin penjualan",
            capabilities: [
              SalesCapabilities.customerRead,
              SalesCapabilities.quotationRead,
              SalesCapabilities.orderRead,
              ProcurementCapabilities.purchaseOrderRead,
              ProcurementCapabilities.supplierPriceRead,
            ],
          })

          yield* roles.grant({
            ...admin,
            roleId: role.id,
            userAccountId: people.clerk,
            legalEntityId: here.legalEntityId,
            reason: "Jabatan",
          })

          /** Every read about one entity or one of its records; drafts store their entity too. */
          const readsOf = (scope: typeof admin, books: typeof here): ReadonlyArray<Read> => {
            const { orderId, purchaseOrderId, customerId } = books
            const legal = { ...scope, legalEntityId: books.legalEntityId }

            return [
              sales.getCustomer({ ...scope, customerId }),
              sales.getQuotation({ ...scope, quotationId: books.plainQuotationId }),
              sales.getOrder({ ...scope, orderId: books.draftOrderId }),
              sales.getOrder({ ...scope, orderId }),
              groups.getGroupOfCustomer({ ...scope, customerId }),
              documents.getCreditStanding({ ...scope, customerId }),
              documents.getQuotation({ ...scope, quotationId: books.quotationId }),
              documents.getFulfillment({ ...scope, orderId: books.draftOrderId }),
              documents.getFulfillment({ ...scope, orderId }),
              documents.listDeliveries({ ...scope, orderId }),
              documents.getDeliverySummary({ ...scope, deliveryId: books.deliveryId }),
              documents.getUndeliveredOrders({ ...legal, asOf }),
              documents.getPipelineFacts(legal),
              documents.listStage({ ...legal, stage: "quotation", limit: 5 }),
              documents.listStage({ ...legal, stage: "order", limit: 5 }),
              procurement.getPurchaseOrder({
                ...scope,
                purchaseOrderId: books.draftPurchaseOrderId,
              }),
              procurement.getPurchaseOrder({ ...scope, purchaseOrderId }),
              procurement.listPurchaseReceipts({ ...scope, purchaseOrderId }),
              purchasing.getMatching({ ...scope, purchaseOrderId }),
              purchasing.listPurchaseReturns({ ...scope, purchaseOrderId }),
              purchasing.listSupplierPrices({
                ...scope,
                supplierAccountId: books.supplierAccountId,
              }),
              purchasing.getPipelineFacts(legal),
              purchasing.listOrdered({ ...legal, limit: 5 }),
              ...pagesOf(legal),
            ]
          }

          const outcomes = (scope: typeof admin, books: typeof here) =>
            Effect.forEach(readsOf(scope, books), outcome)

          const denied = readsOf(clerk, here).map(() => "AuthorizationDenied")
          const answered = yield* outcomes(admin, here)
          const none = readsOf(admin, here).map(() => null)
          assert.deepStrictEqual(yield* refusals(readsOf(admin, here)), none)
          assert.deepStrictEqual(yield* outcomes(clerk, here), answered)
          assert.deepStrictEqual(yield* outcomes(clerk, elsewhere), denied)
          assert.deepStrictEqual(yield* refusals(readsOf(admin, elsewhere)), none)
          assert.deepStrictEqual(yield* outcomes(as(people.stranger), here), denied)

          assert.deepStrictEqual(
            (yield* Effect.all(pagesOf({ ...clerk, legalEntityId: here.legalEntityId }))).map(
              ({ documents: found }) => found.map(({ id }) => id).toSorted(),
            ),
            [
              [here.orderId, here.draftOrderId].toSorted(),
              [here.quotationId, here.plainQuotationId].toSorted(),
              [here.deliveryId],
              [here.purchaseOrderId, here.draftPurchaseOrderId].toSorted(),
              [here.receiptId],
            ],
          )

          // ---- Lists keep only the entity's rows, drafts included.
          const everything = (key: keyof typeof here) => [here[key], elsewhere[key]]

          const rowsOf = (scope: typeof admin) =>
            Effect.all({
              customers: idsOf(sales.listCustomers(scope)),
              quotations: idsOf(sales.listQuotations(scope)),
              orders: idsOf(sales.listOrders(scope)),
              suppliers: idsOf(procurement.listSupplierAccounts(scope)),
              purchaseOrders: idsOf(procurement.listPurchaseOrders(scope)),
              byNumber: Effect.map(
                Effect.forEach(
                  [here.quotationNumber, here.orderNumber, here.deliveryNumber],
                  (number) => idsOf(documents.findByNumber({ ...scope, number })),
                ),
                (found) => found.flat().toSorted(),
              ),
              references: Effect.map(
                Effect.all([
                  idsOf(
                    documents.findReferences({
                      ...scope,
                      type: "sales.quotation",
                      ids: everything("quotationId"),
                    }),
                  ),
                  idsOf(
                    documents.findReferences({
                      ...scope,
                      type: "sales.order",
                      ids: everything("orderId"),
                    }),
                  ),
                  idsOf(
                    documents.findReferences({
                      ...scope,
                      type: "sales.delivery",
                      ids: everything("deliveryId"),
                    }),
                  ),
                  idsOf(
                    purchasing.findReferences({
                      ...scope,
                      type: "procurement.purchase_order",
                      ids: everything("purchaseOrderId"),
                    }),
                  ),
                  idsOf(
                    purchasing.findReferences({
                      ...scope,
                      type: "procurement.receipt",
                      ids: everything("receiptId"),
                    }),
                  ),
                  idsOf(
                    purchasing.findReferences({
                      ...scope,
                      type: "procurement.return",
                      ids: everything("returnId"),
                    }),
                  ),
                ]),
                (found) => found.flat().toSorted(),
              ),
            })

          const kept = (...books: ReadonlyArray<typeof here>) => {
            const all = (...keys: ReadonlyArray<keyof typeof here>) =>
              books.flatMap((book) => keys.map((key) => book[key])).toSorted()

            return {
              customers: all("customerId"),
              quotations: all("quotationId", "plainQuotationId"),
              orders: all("orderId", "draftOrderId"),
              suppliers: all("supplierAccountId"),
              purchaseOrders: all("purchaseOrderId", "draftPurchaseOrderId"),
              // Each entity numbers its own documents, so both hold the same numbers.
              byNumber: all("quotationId", "orderId", "deliveryId"),
              references: all(
                "quotationId",
                "orderId",
                "deliveryId",
                "purchaseOrderId",
                "receiptId",
                "returnId",
              ),
            }
          }

          assert.strictEqual(here.orderNumber, elsewhere.orderNumber)
          assert.deepStrictEqual(yield* rowsOf(admin), kept(here, elsewhere))
          assert.deepStrictEqual(yield* rowsOf(clerk), kept(here))

          // Purchase documents of both entities share their numbers too.
          const purchaseNumbers = (scope: typeof admin) =>
            Effect.gen(function* () {
              const numbers = yield* Effect.promise(
                () => client<{ number: string }[]>`
                  select number from procurement.purchase_orders where id = ${here.purchaseOrderId}
                  union all
                  select number from procurement.purchase_receipts where id = ${here.receiptId}
                  union all
                  select number from procurement.purchase_returns where id = ${here.returnId}`,
              )

              const found = yield* Effect.forEach(numbers, ({ number }) =>
                idsOf(purchasing.findByNumber({ ...scope, number })),
              )

              return found.flat().toSorted()
            })

          const purchased = (books: typeof here) => [
            books.purchaseOrderId,
            books.receiptId,
            books.returnId,
          ]

          assert.deepStrictEqual(
            yield* purchaseNumbers(admin),
            [...purchased(here), ...purchased(elsewhere)].toSorted(),
          )
          assert.deepStrictEqual(yield* purchaseNumbers(clerk), purchased(here).toSorted())

          // ---- A record without an entity needs a tenant-wide grant, also when its customer or its
          // supplier belongs to the clerk's entity.
          const orphan = yield* orderFor(here.customerId)
          yield* run(`
            update sales.orders set legal_entity_id = null where id = '${orphan.id}';
            update sales.orders
            set status = 'confirmed', number = 'SO-OLD', confirmed_at = '2026-03-01',
              confirmation_idempotency_key = 'old'
            where id = '${orphan.id}';
            update procurement.purchase_orders set legal_entity_id = null
            where id = '${here.draftPurchaseOrderId}'`)

          const orphanReads = (scope: typeof admin): ReadonlyArray<Read> => {
            const order = { ...scope, orderId: orphan.id }
            const purchaseOrder = { ...scope, purchaseOrderId: here.draftPurchaseOrderId }

            return [
              sales.getOrder(order),
              documents.getFulfillment(order),
              documents.listDeliveries(order),
              procurement.getPurchaseOrder(purchaseOrder),
              procurement.listPurchaseReceipts(purchaseOrder),
              purchasing.getMatching(purchaseOrder),
              purchasing.listPurchaseReturns(purchaseOrder),
            ]
          }

          assert.deepStrictEqual(
            yield* refusals(orphanReads(admin)),
            orphanReads(admin).map(() => null),
          )
          assert.deepStrictEqual(
            yield* refusals(orphanReads(clerk)),
            orphanReads(clerk).map(() => "AuthorizationDenied"),
          )

          const mentions = (scope: typeof admin) => {
            const legal = { ...scope, legalEntityId: here.legalEntityId }

            return Effect.all({
              listed: Effect.map(idsOf(sales.listOrders(scope)), (ids) => ids.includes(orphan.id)),
              purchaseListed: Effect.map(idsOf(procurement.listPurchaseOrders(scope)), (ids) =>
                ids.includes(here.draftPurchaseOrderId),
              ),
              byNumber: idsOf(documents.findByNumber({ ...scope, number: "SO-OLD" })),
              references: idsOf(
                documents.findReferences({ ...scope, type: "sales.order", ids: [orphan.id] }),
              ),
              atOrder: idsOf(documents.listStage({ ...legal, stage: "order", limit: 5 })),
              counted: Effect.map(documents.getPipelineFacts(legal), ({ orders }) => orders.count),
              undelivered: Effect.map(
                documents.getUndeliveredOrders({ ...legal, asOf }),
                ({ orders, value }) => ({ orders, value }),
              ),
            })
          }

          assert.deepStrictEqual(yield* mentions(admin), {
            listed: true,
            purchaseListed: true,
            byNumber: [orphan.id],
            references: [orphan.id],
            atOrder: [orphan.id],
            counted: 1,
            undelivered: { orders: 2, value: "80.00" },
          })
          assert.deepStrictEqual(yield* mentions(clerk), {
            listed: false,
            purchaseListed: false,
            byNumber: [],
            references: [],
            atOrder: [],
            counted: 0,
            undelivered: { orders: 1, value: "30.00" },
          })

          // The same for a quotation, a customer without a Party role, and a supplier account.
          const legacy = yield* sales.createCustomer({
            ...admin,
            name: "Lama",
            email: "lama@buyer.test",
          })

          const unowned = yield* documents.draftQuotation({
            ...admin,
            customerId: here.customerId,
            today: day,
            validUntil: "2099-12-31",
            currency: "IDR",
            lines: [{ productId: widget.id, quantity: "1", listPrice: "7.00", taxCodeId: null }],
          })

          yield* run(`
            update sales.quotations set legal_entity_id = null where id = '${unowned.id}';
            update sales.quotations
            set status = 'sent', number = 'QUO-OLD', sent_at = '2026-03-01'
            where id = '${unowned.id}';
            update procurement.supplier_accounts set legal_entity_id = null
            where id = '${here.supplierAccountId}'`)

          const unownedReads = (scope: typeof admin): ReadonlyArray<Read> => {
            const customer = { ...scope, customerId: legacy.id }
            const quotation = { ...scope, quotationId: unowned.id }

            return [
              sales.getCustomer(customer),
              documents.getCreditStanding(customer),
              groups.getGroupOfCustomer(customer),
              sales.getQuotation(quotation),
              purchasing.listSupplierPrices({
                ...scope,
                supplierAccountId: here.supplierAccountId,
              }),
            ]
          }

          assert.deepStrictEqual(
            yield* refusals(unownedReads(admin)),
            unownedReads(admin).map(() => null),
          )
          assert.deepStrictEqual(
            yield* refusals(unownedReads(clerk)),
            unownedReads(clerk).map(() => "AuthorizationDenied"),
          )

          const unownedListed = (scope: typeof admin) =>
            Effect.gen(function* () {
              const found = yield* Effect.all([
                idsOf(sales.listCustomers(scope)),
                idsOf(sales.listQuotations(scope)),
                idsOf(
                  documents.findReferences({
                    ...scope,
                    type: "sales.quotation",
                    ids: [unowned.id],
                  }),
                ),
                idsOf(procurement.listSupplierAccounts(scope)),
              ])

              const without = [legacy.id, unowned.id, here.supplierAccountId]

              return found.map((ids) => ids.filter((id) => without.includes(id)))
            })

          assert.deepStrictEqual(yield* unownedListed(admin), [
            [legacy.id],
            [unowned.id],
            [unowned.id],
            [here.supplierAccountId],
          ])
          assert.deepStrictEqual(yield* unownedListed(clerk), [[], [], [], []])

          // A document quotation always has an entity, so without one it is not a document at all.
          const asDocument = (scope: typeof admin) =>
            documents.getQuotation({ ...scope, quotationId: unowned.id })

          assert.deepStrictEqual(yield* refusals([asDocument(admin), asDocument(clerk)]), [
            "QuotationNotFound",
            "QuotationNotFound",
          ])

          // A quotation without an entity counts in none, whoever asks.
          const quotationsAt = (scope: typeof admin) =>
            idsOf(
              documents.listStage({
                ...scope,
                legalEntityId: here.legalEntityId,
                stage: "quotation",
                limit: 5,
              }),
            )

          assert.deepStrictEqual(yield* quotationsAt(admin), [here.quotationId])
          assert.deepStrictEqual(yield* quotationsAt(clerk), [here.quotationId])

          // A draft that an older server left without one records it when it is confirmed.
          const late = yield* orderFor(here.customerId)
          yield* run(`update sales.orders set legal_entity_id = null where id = '${late.id}'`)
          assert.deepStrictEqual(
            yield* refusals([sales.getOrder({ ...clerk, orderId: late.id })]),
            ["AuthorizationDenied"],
          )
          yield* sales.confirmOrder({
            ...admin,
            orderId: late.id,
            commandId: uuidv7(),
            correlationId: uuidv7(),
            idempotencyKey: late.id,
          })
          assert.strictEqual(
            (yield* sales.getOrder({ ...clerk, orderId: late.id })).status,
            "confirmed",
          )

          // ---- Price lists and customer groups are shared, so a limited grant does not reach them.
          assert.strictEqual(yield* outcome(groups.listGroups(clerk)), "AuthorizationDenied")
          assert.strictEqual(
            yield* outcome(documents.listPriceLists({ ...clerk, today: day })),
            "AuthorizationDenied",
          )
        }).pipe(Effect.provide(erpChainLayers(client, [], authorization)))
      }),
    ),
  { timeout: 120_000 },
)
