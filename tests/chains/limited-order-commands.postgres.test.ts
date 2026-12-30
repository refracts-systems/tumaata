import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import {
  AccountingCapabilities,
  AccountingService,
  GeneralLedgerService,
} from "../../erp/modules/accounting/mod.ts"
import {
  InventoryCapabilities,
  InventoryService,
  StockKeepingService,
} from "../../erp/modules/inventory/mod.ts"
import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import {
  ProcurementCapabilities,
  ProcurementService,
  PurchaseApprovalSubject,
  PurchaseDocumentService,
} from "../../erp/modules/procurement/mod.ts"
import { OrderToCashService, ProcessLive, ProcessService } from "../../erp/modules/process/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import {
  SalesCapabilities,
  SalesDocumentService,
  SalesOrderLegalEntityMismatch,
  SalesService,
} from "../../erp/modules/sales/mod.ts"
import { TaxCapabilities } from "../../erp/modules/tax/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { ApprovalCapabilities, ApprovalService } from "../../framework/modules/approvals/mod.ts"
import {
  AuthorizationCapabilities,
  tenantOnlyCapabilities,
} from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const day = "2026-03-10"

type Command = Effect.Effect<unknown, { readonly _tag: string }>

/** The tag each command is refused with, or null for one that is done. */
const refusals = (commands: ReadonlyArray<Command>) =>
  Effect.forEach(commands, (command) =>
    Effect.match(command, { onSuccess: () => null, onFailure: ({ _tag }) => _tag }),
  )

const command = (id: string) => ({
  commandId: id,
  correlationId: id,
  causationId: null,
  idempotencyKey: id,
})

// ADR-0187. [SAL-ENT-1] [PRC-ENT-1]
it.effect.skipIf(databaseUrl === undefined)(
  "sells and buys for one legal entity as a person limited to it",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, roles, tenantId, people, allow, as } = yield* accessFixture(client, [
          "admin",
          "clerk",
          "stranger",
          "approver",
          "outsider",
        ])

        const everything = [
          ...Object.values(AccountingCapabilities),
          ...Object.values(InventoryCapabilities),
          ...Object.values(ProcurementCapabilities),
          ...Object.values(SalesCapabilities),
        ]

        yield* allow(people.admin, [
          AuthorizationCapabilities.roleConfigure,
          AuthorizationCapabilities.roleAssign,
          ApprovalCapabilities.policyConfigure,
          ...everything,
          ...Object.values(PartyCapabilities),
          ...Object.values(ProductCapabilities),
          ...Object.values(TaxCapabilities),
        ])

        // Shared records need a tenant-wide grant of their own.
        const shared = [
          PartyCapabilities.partyRead,
          PartyCapabilities.partyRelationshipRead,
          ProductCapabilities.productRead,
          TaxCapabilities.taxCodeRead,
        ]

        yield* allow(people.clerk, shared)
        yield* allow(people.stranger, shared)

        const admin = as(people.admin)
        const clerk = as(people.clerk)

        yield* Effect.gen(function* () {
          const accounting = yield* AccountingService
          const inventory = yield* InventoryService
          const ledger = yield* GeneralLedgerService
          const orderToCash = yield* OrderToCashService
          const party = yield* PartyService
          const procurement = yield* ProcurementService
          const products = yield* ProductService
          const purchasing = yield* PurchaseDocumentService
          const sales = yield* SalesService
          const selling = yield* SalesDocumentService
          const stock = yield* StockKeepingService
          const workflows = yield* ProcessService

          const widget = yield* products.createProduct({
            ...admin,
            code: "WIDGET",
            name: "Widget",
            type: "stockable",
          })

          const item = yield* stock.registerProductItem({ ...admin, productId: widget.id })

          const account = (code: string, type: "asset" | "revenue") =>
            ledger.createAccount({ ...admin, code, name: code, type })

          const receivable = yield* account("ORDER-AR", "asset")
          const revenue = yield* account("ORDER-REV", "revenue")

          const orderOf = (scope: typeof admin, customerId: string) =>
            sales.createOrder({
              ...scope,
              customerId,
              currency: "IDR",
              lines: [{ itemId: widget.id, quantity: "1", unitPrice: "10.00" }],
            })

          const quotationOf = (scope: typeof admin, customerId: string, validUntil: string) =>
            selling.draftQuotation({
              ...scope,
              customerId,
              today: day,
              validUntil,
              currency: "IDR",
              lines: [{ productId: widget.id, quantity: "1", listPrice: "10.00", taxCodeId: null }],
            })

          const purchaseOf = (scope: typeof admin, supplierAccountId: string) =>
            purchasing.draftPurchaseOrder({
              ...scope,
              supplierAccountId,
              currency: "IDR",
              lines: [{ productId: widget.id, quantity: "20", unitPrice: "6.00", taxCodeId: null }],
            })

          /** An entity with a document for each command, all made by the admin. */
          const booksOf = Effect.fnUntraced(function* (name: string) {
            const { legalEntityId } = yield* Effect.promise(() =>
              seedLegalEntity(client, tenantId, name),
            )

            const legal = { ...admin, legalEntityId }
            yield* ledger.applyChartTemplate({ ...legal, template: "neutral_trading" })

            const [warehouse] = yield* Effect.promise(async () => {
              await client`
                insert into accounting.accounting_periods
                  (tenant_id, legal_entity_id, starts_on, ends_on)
                values (${tenantId}, ${legalEntityId}, '1970-01-01', '2026-12-31')`

              return await client<{ id: string }[]>`
                insert into inventory.warehouses (tenant_id, legal_entity_id, name)
                values (${tenantId}, ${legalEntityId}, ${name}) returning id`
            })

            const warehouseId = warehouse!.id

            yield* accounting.configureRevenuePosting({
              ...legal,
              receivableAccountId: receivable.id,
              revenueAccountId: revenue.id,
            })

            const relationshipOf = Effect.fnUntraced(function* (kind: "customer" | "supplier") {
              const { id: partyId } = yield* party.create({
                ...admin,
                kind: "organization",
                name: `${name} ${uuidv7()}`,
              })

              yield* party.assignRole({ ...admin, partyId, role: kind })

              return (yield* party.createRelationship({ ...legal, partyId, kind })).id
            })

            const customer = yield* selling.createPartyCustomer({
              ...admin,
              partyRelationshipId: yield* relationshipOf("customer"),
              email: `${legalEntityId}@buyer.test`,
            })

            const supplier = yield* procurement.createSupplierAccount({
              ...admin,
              supplierRelationshipId: yield* relationshipOf("supplier"),
            })

            // ---- Purchase orders.
            const purchase = purchaseOf(admin, supplier.id).pipe(
              Effect.map(({ purchaseOrderId }) => purchaseOrderId),
            )

            const released = Effect.gen(function* () {
              const purchaseOrderId = yield* purchase

              const { lines } = yield* purchasing.releasePurchaseOrder({
                ...admin,
                purchaseOrderId,
                idempotencyKey: purchaseOrderId,
              })

              return { purchaseOrderId, purchaseOrderLineId: lines[0]!.purchaseOrderLineId }
            })

            const received = yield* released

            const receipt = yield* purchasing.receiveValued({
              ...admin,
              purchaseOrderId: received.purchaseOrderId,
              warehouseId,
              receiptDate: day,
              lines: [{ purchaseOrderLineId: received.purchaseOrderLineId, quantity: "20" }],
            })

            const returnId = uuidv7()

            yield* purchasing.returnToSupplier({
              ...admin,
              returnId,
              purchaseOrderId: received.purchaseOrderId,
              warehouseId,
              returnDate: day,
              lines: [{ purchaseOrderLineId: received.purchaseOrderLineId, quantity: "1" }],
            })

            yield* inventory.receiveStock({
              ...admin,
              warehouseId,
              itemId: item.id,
              quantity: "20",
            })

            // ---- Quotations.
            const draft = quotationOf(admin, customer.id, "2026-12-31")

            const sent = Effect.gen(function* () {
              const { id: quotationId } = yield* draft
              yield* selling.sendQuotation({ ...admin, quotationId })

              return quotationId
            })

            const accepted = yield* sent
            yield* selling.acceptQuotation({ ...admin, quotationId: accepted, today: day })

            const lapsed = yield* quotationOf(admin, customer.id, "2026-03-11")
            yield* selling.sendQuotation({ ...admin, quotationId: lapsed.id })

            // ---- Sales orders.
            const order = orderOf(admin, customer.id).pipe(Effect.map(({ id }) => id))

            const confirmed = Effect.gen(function* () {
              const orderId = yield* order
              yield* sales.confirmOrder({ ...admin, orderId, ...command(orderId) })

              return orderId
            })

            const lineOf = Effect.fnUntraced(function* (orderId: string) {
              const { lines } = yield* selling.getFulfillment({ ...admin, orderId })

              return { orderId, orderLineId: lines[0]!.orderLineId }
            })

            const deliverable = yield* lineOf(yield* confirmed)
            const delivered = yield* lineOf(yield* confirmed)
            const deliveryId = uuidv7()

            yield* selling.recordDelivery({
              ...admin,
              deliveryId,
              orderId: delivered.orderId,
              warehouseId,
              deliveryDate: day,
              lines: [{ orderLineId: delivered.orderLineId, quantity: "1" }],
            })

            const processed = Effect.gen(function* () {
              const orderId = yield* order

              yield* workflows.confirmOrder({
                ...legal,
                orderId,
                warehouseId,
                ...command(`confirm:${orderId}`),
              })

              return orderId
            })

            const cancelledRun = yield* processed

            const cancelled = {
              orderId: cancelledRun,
              ...command(`cancel:${cancelledRun}`),
            }

            yield* workflows.cancelOrder({ ...admin, ...cancelled })

            return {
              legalEntityId,
              warehouseId,
              customerId: customer.id,
              supplierAccountId: supplier.id,
              newCustomer: yield* relationshipOf("customer"),
              newSupplier: yield* relationshipOf("supplier"),
              received,
              receiptId: receipt.id,
              returnId,
              toApprove: yield* purchase,
              toSetCurrency: yield* purchase,
              toRelease: yield* purchase,
              toConfirmPurchase: yield* purchase,
              toCancelPurchase: yield* released,
              toReceive: yield* released,
              toReceiveValued: yield* released,
              toSend: (yield* draft).id,
              toAccept: yield* sent,
              toReject: yield* sent,
              accepted,
              lapsedId: lapsed.id,
              toConfirm: yield* order,
              toCancel: yield* confirmed,
              confirmed: yield* confirmed,
              deliverable,
              delivered,
              deliveryId,
              toProcess: yield* order,
              toCancelRun: yield* processed,
              toFulfill: yield* processed,
              cancelled,
            }
          })

          const here = yield* booksOf("PT Sini")
          const elsewhere = yield* booksOf("PT Sana")

          const role = yield* roles.create({
            ...admin,
            name: "Penjualan dan pembelian",
            capabilities: everything.filter(
              (capability) => tenantOnlyCapabilities([capability]).length === 0,
            ),
          })

          yield* roles.grant({
            ...admin,
            roleId: role.id,
            userAccountId: people.clerk,
            legalEntityId: here.legalEntityId,
            reason: "Jabatan",
          })

          const receiptOf = (scope: typeof admin, books: typeof here) => ({
            ...scope,
            purchaseOrderId: books.toReceiveValued.purchaseOrderId,
            warehouseId: books.warehouseId,
            receiptDate: day,
            lines: [
              {
                purchaseOrderLineId: books.toReceiveValued.purchaseOrderLineId,
                quantity: "1",
              },
            ],
          })

          const returnOf = (scope: typeof admin, books: typeof here) => ({
            ...scope,
            purchaseOrderId: books.received.purchaseOrderId,
            warehouseId: books.warehouseId,
            returnDate: day,
            lines: [{ purchaseOrderLineId: books.received.purchaseOrderLineId, quantity: "1" }],
          })

          const deliveryOf = (scope: typeof admin, books: typeof here) => ({
            ...scope,
            orderId: books.deliverable.orderId,
            warehouseId: books.warehouseId,
            deliveryDate: day,
            lines: [{ orderLineId: books.deliverable.orderLineId, quantity: "1" }],
          })

          const runOf = (scope: typeof admin, books: typeof here, orderId: string) => ({
            ...scope,
            orderId,
            warehouseId: books.warehouseId,
            legalEntityId: books.legalEntityId,
            ...command(`confirm:${orderId}`),
          })

          /** Every command about one entity. Each works once, so a refusal must not act. */
          const commandsOf = (
            scope: typeof admin,
            books: typeof here,
            run: string,
          ): ReadonlyArray<Command> => [
            selling.createPartyCustomer({
              ...scope,
              partyRelationshipId: books.newCustomer,
              email: `${run}-${books.newCustomer}@buyer.test`,
            }),
            selling.setCreditLimit({
              reason: "Agreed with finance",
              ...scope,
              customerId: books.customerId,
              creditLimit: "1000000.00",
            }),
            sales.createQuotation({ ...scope, customerId: books.customerId, total: "10.00" }),
            quotationOf(scope, books.customerId, "2026-12-31"),
            selling.sendQuotation({ ...scope, quotationId: books.toSend }),
            selling.acceptQuotation({ ...scope, quotationId: books.toAccept, today: day }),
            selling.rejectQuotation({ ...scope, quotationId: books.toReject }),
            selling.convertQuotation({ ...scope, quotationId: books.accepted }),
            orderOf(scope, books.customerId),
            sales.confirmOrder({
              ...scope,
              orderId: books.toConfirm,
              ...command(books.toConfirm),
            }),
            sales.cancelConfirmedOrder({ ...scope, orderId: books.toCancel }),
            sales.getConfirmedOrderTotal({ ...scope, orderId: books.confirmed }),
            orderToCash.deliverOrder(deliveryOf(scope, books)),
            workflows.confirmOrder(runOf(scope, books, books.toProcess)),
            workflows.cancelOrder({
              ...scope,
              orderId: books.toCancelRun,
              ...command(`cancel:${books.toCancelRun}`),
            }),
            workflows.fulfillOrder({
              ...scope,
              orderId: books.toFulfill,
              ...command(`fulfill:${books.toFulfill}`),
            }),
            procurement.createSupplierAccount({
              ...scope,
              supplierRelationshipId: books.newSupplier,
            }),
            purchasing.setSupplierPrice({
              ...scope,
              supplierAccountId: books.supplierAccountId,
              productId: widget.id,
              currency: "IDR",
              unitPrice: "6.00",
            }),
            purchaseOf(scope, books.supplierAccountId),
            procurement.createPurchaseOrder({
              ...scope,
              supplierAccountId: books.supplierAccountId,
              currency: "IDR",
              lines: [{ itemId: widget.id, quantity: "1", unitPrice: "6.00" }],
            }),
            purchasing.requestPurchaseApproval({ ...scope, purchaseOrderId: books.toApprove }),
            purchasing.setPurchaseOrderCurrency({
              ...scope,
              purchaseOrderId: books.toSetCurrency,
              currency: "IDR",
            }),
            purchasing.releasePurchaseOrder({
              ...scope,
              purchaseOrderId: books.toRelease,
              idempotencyKey: books.toRelease,
            }),
            procurement.confirmPurchaseOrder({
              ...scope,
              purchaseOrderId: books.toConfirmPurchase,
              idempotencyKey: books.toConfirmPurchase,
            }),
            procurement.cancelPurchaseOrder({
              ...scope,
              purchaseOrderId: books.toCancelPurchase.purchaseOrderId,
            }),
            procurement
              .receivePurchaseOrder({
                ...scope,
                purchaseOrderId: books.toReceive.purchaseOrderId,
                warehouseId: books.warehouseId,
                idempotencyKey: books.toReceive.purchaseOrderId,
                lines: [
                  {
                    purchaseOrderLineId: books.toReceive.purchaseOrderLineId,
                    quantity: "1",
                  },
                ],
              })
              .pipe(Effect.provideService(InventoryService, inventory)),
            purchasing.receiveValued(receiptOf(scope, books)),
            purchasing.returnToSupplier(returnOf(scope, books)),
          ]

          const done = commandsOf(admin, here, "").map(() => null)
          const denied = done.map(() => "AuthorizationDenied")

          assert.deepStrictEqual(yield* refusals(commandsOf(clerk, elsewhere, "clerk")), denied)
          assert.deepStrictEqual(
            yield* refusals(commandsOf(as(people.stranger), here, "stranger")),
            denied,
          )

          // ---- An id or key used in another entity gives nothing of what it recorded there.
          const repeated: ReadonlyArray<Command> = [
            selling.recordDelivery({
              ...deliveryOf(clerk, here),
              deliveryId: elsewhere.deliveryId,
            }),
            purchasing.receiveValued({
              ...receiptOf(clerk, here),
              receiptId: elsewhere.receiptId,
            }),
            purchasing.returnToSupplier({
              ...returnOf(clerk, here),
              returnId: elsewhere.returnId,
            }),
            workflows.confirmOrder(runOf(clerk, elsewhere, elsewhere.toFulfill)),
            workflows.cancelOrder({ ...clerk, ...elsewhere.cancelled }),
            // The entity named for the journal does not open an order of another one.
            workflows.confirmOrder({
              ...runOf(clerk, here, elsewhere.toProcess),
              idempotencyKey: uuidv7(),
            }),
          ]

          assert.deepStrictEqual(
            yield* refusals(repeated),
            repeated.map(() => "AuthorizationDenied"),
          )

          // Someone who may act in both still cannot confirm an order for the other entity.
          const misplaced = yield* Effect.flip(
            workflows.confirmOrder({
              ...runOf(admin, here, elsewhere.toProcess),
              idempotencyKey: uuidv7(),
            }),
          )

          assert.instanceOf(misplaced, SalesOrderLegalEntityMismatch)

          assert.deepStrictEqual(yield* refusals(commandsOf(clerk, here, "clerk")), done)
          // The refused commands changed nothing: each still works there for the admin.
          assert.deepStrictEqual(yield* refusals(commandsOf(admin, elsewhere, "admin")), done)
          // A repeat of the person's own command gives what it recorded.
          assert.deepStrictEqual(
            yield* refusals([
              workflows.confirmOrder(runOf(clerk, here, here.toProcess)),
              workflows.cancelOrder({
                ...clerk,
                orderId: here.toCancelRun,
                ...command(`cancel:${here.toCancelRun}`),
              }),
            ]),
            [null, null],
          )

          // ---- Lapsed quotations expire where the person decides them, and nowhere else.
          const asOf = "2026-04-01"
          assert.deepStrictEqual(yield* selling.expireQuotations({ ...clerk, asOf }), [
            here.lapsedId,
          ])
          assert.deepStrictEqual(yield* selling.expireQuotations({ ...admin, asOf }), [
            elsewhere.lapsedId,
          ])

          // ---- A refusal comes before the credit limit, which would name the customer's balance.
          const { id: overLimit } = yield* orderOf(admin, elsewhere.customerId)
          yield* selling.setCreditLimit({
            reason: "Agreed with finance",
            ...admin,
            customerId: elsewhere.customerId,
            creditLimit: "1.00",
          })

          const confirmOver = (scope: typeof admin) =>
            sales.confirmOrder({ ...scope, orderId: overLimit, ...command(overLimit) })

          // ---- A customer without a Party has no legal entity.
          const loose = (scope: typeof admin) =>
            sales.createCustomer({ ...scope, name: "Tanpa badan", email: "loose@buyer.test" })

          assert.deepStrictEqual(
            yield* refusals([confirmOver(clerk), confirmOver(admin), loose(clerk), loose(admin)]),
            ["AuthorizationDenied", "CreditLimitExceeded", "AuthorizationDenied", null],
          )

          // ---- An order over the limit is approved by someone who approves in its entity.
          const approvals = yield* ApprovalService

          yield* approvals.configurePolicy({
            reason: "Agreed with finance",
            ...admin,
            subjectType: PurchaseApprovalSubject,
            threshold: "100.00",
            approverCapability: ProcurementCapabilities.purchaseOrderApprove,
          })

          for (const [userAccountId, books] of [
            [people.approver, here],
            [people.outsider, elsewhere],
          ] as const) {
            yield* roles.grant({
              ...admin,
              roleId: role.id,
              userAccountId,
              legalEntityId: books.legalEntityId,
              reason: "Penyetuju",
            })
          }

          const { purchaseOrderId, approval } = yield* purchaseOf(clerk, here.supplierAccountId)

          const decide = (person: string) =>
            approvals.decide({ ...as(person), requestId: approval!.id, decision: "approve" })

          const release = purchasing.releasePurchaseOrder({
            ...clerk,
            purchaseOrderId,
            idempotencyKey: purchaseOrderId,
          })

          assert.strictEqual(approval!.legalEntityId, here.legalEntityId)
          assert.deepStrictEqual(
            yield* refusals([
              release,
              decide(people.clerk),
              decide(people.outsider),
              decide(people.approver),
              release,
            ]),
            [
              "PurchaseOrderApprovalRequired",
              "SelfApprovalForbidden",
              "AuthorizationDenied",
              null,
              null,
            ],
          )
        }).pipe(
          Effect.provide(
            ProcessLive.pipe(Layer.provideMerge(erpChainLayers(client, [], authorization))),
          ),
        )
      }),
    ),
  { timeout: 120_000 },
)
