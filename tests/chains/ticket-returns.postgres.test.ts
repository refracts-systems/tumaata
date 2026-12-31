import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import {
  InventoryCapabilities,
  InventoryService,
  StockKeepingService,
} from "../../erp/modules/inventory/mod.ts"
import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import { OrderToCashService } from "../../erp/modules/process/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import {
  SalesCapabilities,
  SalesDocumentService,
  SalesService,
} from "../../erp/modules/sales/mod.ts"
import { SituationsCapabilities } from "../../erp/modules/situations/mod.ts"
import { TaxCapabilities } from "../../erp/modules/tax/mod.ts"
import { runExtensionMigrations } from "../../erp/runtime/migrator/extensions.ts"
import { HelpdeskCapabilities, HelpdeskService } from "../../extensions/helpdesk/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { ApprovalCapabilities } from "../../framework/modules/approvals/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import {
  addFixtureBillingAddress,
  grantsFor,
  seedErpFixture,
  seedLegalEntity,
} from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const lead = person("tr-lead")
const agent = person("tr-agent")
const requester = person("tr-requester")
const day = "2026-12-20"
const later = "2026-12-22"

/** Runs an effect and gives the tag it is refused with, or null when it is done. */
const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

/** The same, with the reason when the failure has one. */
const reason = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, {
    onSuccess: () => null,
    onFailure: (error) => ("reason" in error ? error.reason : error._tag),
  })

it.effect.skipIf(databaseUrl === undefined)(
  "[HD-RET-1] opens a customer return from a ticket and leaves the return to Sales",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        yield* runExtensionMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const other = yield* Effect.promise(() => seedLegalEntity(client, tenantId, "Sister"))

        const grants = [
          ...grantsFor(
            lead.userAccountId,
            tenantId,
            [
              AccountingCapabilities,
              ApprovalCapabilities,
              HelpdeskCapabilities,
              InventoryCapabilities,
              PartyCapabilities,
              ProductCapabilities,
              SalesCapabilities,
              SituationsCapabilities,
              TaxCapabilities,
            ].flatMap((owner) => Object.values(owner)),
          ),
          // May work on tickets, and has no right in Sales.
          ...grantsFor(agent.userAccountId, tenantId, [
            HelpdeskCapabilities.ticketRead,
            HelpdeskCapabilities.ticketResolve,
          ]),
          ...grantsFor(requester.userAccountId, tenantId, [HelpdeskCapabilities.ticketCreate]),
        ]

        yield* Effect.gen(function* () {
          const scope = { principal: lead, tenantId }
          const helpdesk = yield* HelpdeskService
          const party = yield* PartyService
          const sales = yield* SalesService
          const documents = yield* SalesDocumentService
          const process = yield* OrderToCashService
          const inventory = yield* InventoryService
          const stock = yield* StockKeepingService
          const products = yield* ProductService
          const ledger = yield* GeneralLedgerService

          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })
          const main = yield* inventory.createWarehouse({ ...scope, legalEntityId, name: "Utama" })

          const buyer = Effect.fnUntraced(function* (name: string) {
            const { id } = yield* party.create({ ...scope, kind: "organization", name })
            yield* party.assignRole({ ...scope, partyId: id, role: "customer" })

            const { id: partyRelationshipId } = yield* party.createRelationship({
              ...scope,
              partyId: id,
              legalEntityId,
              kind: "customer",
            })

            return { id, partyRelationshipId }
          })

          const buying = yield* buyer("PT Pembeli")
          const stranger = yield* buyer("PT Lain")
          yield* addFixtureBillingAddress(scope, buying.id)

          const customer = yield* documents.createPartyCustomer({
            ...scope,
            partyRelationshipId: buying.partyRelationshipId,
            email: "finance@pembeli.test",
          })

          const { id: productId } = yield* products.createProduct({
            ...scope,
            code: "WIDGET",
            name: "Widget",
            type: "stockable",
          })

          yield* stock.registerProductItem({ ...scope, productId, tracking: "none" })
          yield* stock.receiveValued({
            ...scope,
            warehouseId: main.id,
            postingDate: day,
            source: { type: "inventory.opening_stock", id: uuidv7() },
            counterRole: "inventory_adjustment",
            lines: [{ itemId: productId, quantity: "100", unitCost: "6.00" }],
          })

          const { id: quotationId } = yield* documents.draftQuotation({
            ...scope,
            today: day,
            customerId: customer.id,
            validUntil: later,
            currency: "IDR",
            lines: [{ productId, quantity: "10", listPrice: "10.00" }],
          })

          yield* documents.sendQuotation({ ...scope, quotationId })
          yield* documents.acceptQuotation({ ...scope, today: day, quotationId })
          const { orderId } = yield* documents.convertQuotation({ ...scope, quotationId })
          yield* sales.confirmOrder({
            ...scope,
            orderId,
            commandId: uuidv7(),
            correlationId: uuidv7(),
            idempotencyKey: `confirm-${orderId}`,
          })

          const { lines } = yield* documents.getFulfillment({ ...scope, orderId })
          const orderLineId = lines[0]!.orderLineId

          const { delivery } = yield* process.deliverOrder({
            ...scope,
            orderId,
            warehouseId: main.id,
            deliveryDate: day,
            lines: [{ orderLineId, quantity: "10" }],
          })

          const ticketOf = (title: string, customerId?: string, entity = legalEntityId) =>
            helpdesk.createTicket({
              principal: requester,
              tenantId,
              legalEntityId: entity,
              title,
              ...(customerId === undefined ? undefined : { customerId }),
            })

          const open = (
            ticketId: string,
            returnId: string,
            { principal = lead, quantity = "1", deliveryId = delivery.id } = {},
          ) =>
            helpdesk.openCustomerReturn({
              principal,
              tenantId,
              ticketId,
              returnId,
              deliveryId,
              requestedOn: later,
              reason: "Barang rusak",
              lines: [{ orderLineId, quantity, goodsBack: true, resolution: "credit" }],
            })

          const list = (ticketId: string, principal = lead) =>
            helpdesk.listCustomerReturns({ principal, tenantId, ticketId })

          // The delivery is chosen from those of the customer of the ticket.
          const deliveriesOf = (partyId: string, number?: string, principal = lead) =>
            documents.listReturnableDeliveries({
              principal,
              tenantId,
              legalEntityId,
              partyId,
              ...(number === undefined ? undefined : { number }),
            })

          const delivered = (returnable: string) => [
            {
              deliveryId: delivery.id,
              number: delivery.number,
              deliveryDate: day,
              lines: [{ orderId, orderLineId, productId, delivered: "10", returnable }],
            },
          ]

          assert.deepStrictEqual(
            [
              yield* deliveriesOf(buying.id),
              yield* deliveriesOf(buying.id, delivery.number.slice(-3).toLowerCase()),
              yield* deliveriesOf(buying.id, "%"),
              yield* deliveriesOf(stranger.id),
              yield* refusal(deliveriesOf(buying.id, undefined, agent)),
            ],
            [delivered("10"), delivered("10"), [], [], "AuthorizationDenied"],
          )

          const ticket = yield* ticketOf("Barang rusak", buying.id)
          const returnId = uuidv7()

          // ---- Refused: nothing is opened in Sales either.
          const wrong = yield* ticketOf("Pelanggan lain", stranger.id)
          const sister = yield* ticketOf("Badan hukum lain", undefined, other.legalEntityId)
          assert.deepStrictEqual(
            [
              yield* reason(open(wrong.id, returnId)),
              yield* reason(open(sister.id, returnId)),
              yield* refusal(open(ticket.id, returnId, { deliveryId: uuidv7() })),
              yield* refusal(open(ticket.id, returnId, { quantity: "11" })),
              // Whoever asked for help does not work on the ticket.
              yield* refusal(open(ticket.id, returnId, { principal: requester })),
              // The rights of Sales are not lent by the ticket.
              yield* refusal(open(ticket.id, returnId, { principal: agent })),
              yield* refusal(documents.getReturn({ ...scope, returnId })),
            ],
            [
              "other_customer",
              "other_legal_entity",
              "DeliveryNotFound",
              "ReturnExceedsDelivery",
              "TicketNotFound",
              "AuthorizationDenied",
              "ReturnNotFound",
            ],
          )
          assert.deepStrictEqual(yield* list(ticket.id), [])

          // ---- Opened once, also when the request is repeated.
          const before = yield* helpdesk.getTicket({ ...scope, ticketId: ticket.id })
          const opened = yield* open(ticket.id, returnId)
          const inSales = yield* documents.getReturn({ ...scope, returnId })
          assert.deepStrictEqual(opened.customerReturn, inSales)
          assert.deepStrictEqual(
            [opened.number, opened.openedBy, inSales.origin],
            [inSales.number, lead.userAccountId, "customer"],
          )
          assert.deepStrictEqual(yield* open(ticket.id, returnId), opened)
          assert.deepStrictEqual(yield* list(ticket.id), [opened])

          // The ticket stays what it was: the return does not stand in for its state.
          assert.deepStrictEqual(
            yield* helpdesk.getTicket({ ...scope, ticketId: ticket.id }),
            before,
          )
          const history = yield* helpdesk.listEvents({ ...scope, ticketId: ticket.id })
          assert.deepStrictEqual(
            history
              .filter(({ kind }) => kind === "return_opened")
              .map(({ actor, note }) => [actor, note]),
            [[lead.userAccountId, opened.number]],
          )

          // ---- A return comes from one ticket; a ticket without a customer may open one.
          const inside = yield* ticketOf("Tanpa pelanggan")
          assert.strictEqual(yield* reason(open(inside.id, returnId)), "other_ticket")
          yield* open(inside.id, uuidv7())
          assert.deepStrictEqual(yield* deliveriesOf(buying.id), delivered("8"))

          // ---- Without rights in Sales, only the number is seen.
          assert.deepStrictEqual(
            [yield* list(ticket.id, requester), yield* list(ticket.id, agent)],
            [[{ ...opened, customerReturn: null }], [{ ...opened, customerReturn: null }]],
          )

          // ---- The state is read from Sales, and a closed return does not touch the ticket.
          yield* documents.closeReturn({ ...scope, returnId })
          assert.strictEqual((yield* list(ticket.id))[0]!.customerReturn?.status, "closed")
          assert.strictEqual(
            (yield* helpdesk.getTicket({ ...scope, ticketId: ticket.id })).status,
            before.status,
          )

          // ---- A resolved ticket answers a repeated request and opens nothing new.
          yield* helpdesk.assign({ ...scope, ticketId: inside.id, assignee: lead.userAccountId })
          yield* helpdesk.resolve({ ...scope, ticketId: inside.id, resolution: "Diganti" })
          const [kept] = yield* list(inside.id)
          assert.strictEqual((yield* open(inside.id, kept!.returnId)).number, kept!.number)
          assert.strictEqual(yield* refusal(open(inside.id, uuidv7())), "TicketInvalidState")

          // ---- The rows cannot be changed, deleted, or truncated.
          for (const statement of [
            "update helpdesk.ticket_returns set number = 'X'",
            "delete from helpdesk.ticket_returns",
            "truncate helpdesk.ticket_returns",
          ]) {
            const failed = yield* Effect.promise(() =>
              client.unsafe(statement).then(
                () => false,
                () => true,
              ),
            )

            assert.isTrue(failed, statement)
          }
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  180_000,
)
