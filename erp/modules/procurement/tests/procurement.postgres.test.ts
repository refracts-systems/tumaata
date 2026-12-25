import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { Database, DatabaseFailure, uuidv7 } from "../../../../framework/foundation/mod.ts"
import {
  makePostgresDatabase,
  runMigrations,
  WebCryptoLive,
} from "../../../../framework/platform/mod.ts"
import { noOrderLayout } from "../../../../tests/support/no-order-layout.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { makeAuthService } from "../../../../framework/modules/auth/mod.ts"
import {
  AuthorizationService,
  makeAuthorizationTestLayer,
} from "../../../../framework/modules/authorization/mod.ts"
import {
  makeUserAccountService,
  UserAccountService,
} from "../../../../framework/modules/identity/mod.ts"
import {
  InventoryCapabilities,
  InventoryService,
  makeInventoryService,
} from "../../inventory/mod.ts"
import {
  makeMessagingService,
  MessagingService,
} from "../../../../framework/modules/messaging/mod.ts"
import { NumberingLive } from "../../../../framework/modules/numbering/mod.ts"
import { makePartyService, PartyCapabilities, PartyService } from "../../party/mod.ts"
import {
  makeProcurementService,
  ProcurementCapabilities,
  ProcurementPurchaseOrderConfirmedEvent,
  PurchaseOrderConfirmationIdempotencyConflict,
  PurchaseOrderHasReceipts,
  PurchaseOrderInvalidState,
  PurchaseOrderNotFound,
  PurchaseReceiptInventoryReferenceNotFound,
  PurchaseReceiptQuantityExceeded,
  SupplierAccountAlreadyExists,
  SupplierAccountNotFound,
  SupplierRelationshipNotEligible,
} from "../mod.ts"
import { postgresCode, postgresConstraint } from "../../../../tests/support/postgres-error.ts"
import { rupiahBaseCurrency } from "../../../../tests/support/base-currency.ts"
import { untaxedPieces } from "../../../../tests/support/purchase-facts.ts"

const databaseUrl = process.env["DATABASE_URL"]
const principal = { userAccountId: "procurement-postgres", sessionId: "session" }

const postgresFailure = <A>(effect: () => Promise<A>) =>
  Effect.tryPromise({ try: effect, catch: (cause) => cause }).pipe(Effect.flip)

const capabilities = [
  PartyCapabilities.partyCreate,
  PartyCapabilities.legalEntityCreate,
  PartyCapabilities.partyRoleAssign,
  PartyCapabilities.partyRelationshipCreate,
  PartyCapabilities.partyRelationshipRead,
  PartyCapabilities.partyRead,
  ProcurementCapabilities.supplierAccountCreate,
  ProcurementCapabilities.purchaseOrderCreate,
  ProcurementCapabilities.purchaseOrderConfirm,
  ProcurementCapabilities.purchaseOrderRead,
  ProcurementCapabilities.purchaseOrderCancel,
  ProcurementCapabilities.purchaseReceiptReceive,
  InventoryCapabilities.warehouseCreate,
  InventoryCapabilities.itemCreate,
  InventoryCapabilities.stockReceive,
] as const

// [PRC-PO-1]
it.effect.skipIf(databaseUrl === undefined)(
  "enforces Procurement supplier and purchase order invariants in PostgreSQL",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const database = makePostgresDatabase(client)

        const userAccountService = yield* makeUserAccountService.pipe(
          Effect.provideService(Database, database),
        )

        const auth = yield* makeAuthService.pipe(
          Effect.provideService(Database, database),
          Effect.provide(WebCryptoLive),
          Effect.provideService(UserAccountService, userAccountService),
        )

        const tenant = yield* auth.createTenant({ slug: `procurement-${uuidv7()}` })

        const otherTenant = yield* auth.createTenant({
          slug: `procurement-other-${uuidv7()}`,
        })

        const authorizationLayer = makeAuthorizationTestLayer(
          [tenant.id, otherTenant.id].flatMap((tenantId) =>
            capabilities.map((capability) => ({
              userAccountId: principal.userAccountId,
              tenantId,
              capability,
            })),
          ),
        )

        yield* Effect.gen(function* () {
          const authorization = yield* AuthorizationService

          const party = yield* makePartyService.pipe(
            Effect.provideService(Database, database),
            Effect.provideService(AuthorizationService, authorization),
          )

          const messaging = yield* makeMessagingService.pipe(
            Effect.provideService(Database, database),
          )

          const procurement = yield* Effect.provide(
            makeProcurementService,
            Layer.mergeAll(
              Layer.succeed(Database, database),
              Layer.succeed(AuthorizationService, authorization),
              Layer.succeed(PartyService, party),
              Layer.succeed(MessagingService, messaging),
              noOrderLayout,
              NumberingLive.pipe(Layer.provide(Layer.succeed(Database, database))),
              rupiahBaseCurrency,
              untaxedPieces,
            ),
          )

          const createSupplierRelationship = (scopeTenantId: string) =>
            Effect.gen(function* () {
              const owner = yield* party.create({
                principal,
                tenantId: scopeTenantId,
                kind: "organization",
                name: "Buying Legal Entity",
              })

              const legalEntity = yield* party.createLegalEntity({
                principal,
                tenantId: scopeTenantId,
                organizationId: owner.id,
              })

              const supplier = yield* party.create({
                principal,
                tenantId: scopeTenantId,
                kind: "organization",
                name: "Supplier",
              })

              yield* party.assignRole({
                principal,
                tenantId: scopeTenantId,
                partyId: supplier.id,
                role: "supplier",
              })

              return yield* party.createRelationship({
                principal,
                tenantId: scopeTenantId,
                partyId: supplier.id,
                legalEntityId: legalEntity.id,
                kind: "supplier",
              })
            })

          const relationship = yield* createSupplierRelationship(tenant.id)
          const otherRelationship = yield* createSupplierRelationship(otherTenant.id)

          const input = {
            principal,
            tenantId: tenant.id,
            supplierRelationshipId: relationship.id,
          }

          const account = yield* procurement.createSupplierAccount(input)
          assert.strictEqual(account.partyId, relationship.partyId)
          assert.strictEqual(account.legalEntityId, relationship.legalEntityId)
          assert.instanceOf(
            yield* Effect.flip(procurement.createSupplierAccount(input)),
            SupplierAccountAlreadyExists,
          )
          assert.instanceOf(
            yield* Effect.flip(
              procurement.createSupplierAccount({
                principal,
                tenantId: tenant.id,
                supplierRelationshipId: otherRelationship.id,
              }),
            ),
            SupplierRelationshipNotEligible,
          )

          const invalidScope = yield* postgresFailure(
            () =>
              client`
              insert into procurement.supplier_accounts (tenant_id, supplier_relationship_id)
              values (${tenant.id}, ${otherRelationship.id})
            `,
          )

          assert.strictEqual(postgresCode(invalidScope), "23503")
          assert.strictEqual(
            postgresConstraint(invalidScope),
            "supplier_accounts_tenant_supplier_relationship_fkey",
          )

          const otherAccount = yield* procurement.createSupplierAccount({
            principal,
            tenantId: otherTenant.id,
            supplierRelationshipId: otherRelationship.id,
          })

          const lines = [
            { itemId: uuidv7(), quantity: "3", unitPrice: "12.34" },
            { itemId: uuidv7(), quantity: "2", unitPrice: "0.01" },
          ]

          const order = yield* procurement.createPurchaseOrder({
            principal,
            tenantId: tenant.id,
            supplierAccountId: account.id,
            currency: "IDR",
            lines,
          })

          assert.strictEqual(order.total, "37.04")
          assert.deepStrictEqual(
            (yield* procurement.listSupplierAccounts({
              principal,
              tenantId: tenant.id,
            })).map(({ id }) => id),
            [account.id],
          )

          // ADR-0201 decision 7: by the start of a word of the supplier's name.
          const named = (search: string) =>
            procurement
              .listSupplierAccounts({ principal, tenantId: tenant.id, search })
              .pipe(Effect.map((found) => found.map(({ id }) => id)))

          assert.deepStrictEqual(
            [yield* named("suppl"), yield* named("plier"), yield* named("su")],
            [[account.id], [], []],
          )
          assert.deepStrictEqual(
            (yield* procurement.listPurchaseOrders({
              principal,
              tenantId: tenant.id,
              status: "draft",
            })).map(({ id }) => id),
            [order.id],
          )
          assert.deepStrictEqual(
            yield* procurement.listPurchaseOrders({
              principal,
              tenantId: otherTenant.id,
            }),
            [],
          )

          const persisted = yield* Effect.promise(
            () =>
              client<
                {
                  id: string
                  status: string
                  total: string
                  line_id: string
                  item_id: string
                  quantity: string
                  unit_price: string
                  position: number
                  unit_of_measure: string
                }[]
              >`
              select po.id, po.status, po.total, pol.id as line_id,
                pol.item_id, pol.quantity, pol.unit_price, pol.position, pol.unit_of_measure
              from procurement.purchase_orders po
              join procurement.purchase_order_lines pol
                on pol.tenant_id = po.tenant_id and pol.purchase_order_id = po.id
              where po.tenant_id = ${tenant.id} and po.id = ${order.id}
              order by pol.item_id
            `,
          )

          assert.strictEqual(persisted.length, 2)
          assert.isTrue(persisted.every((row) => row.status === "draft" && row.total === "37.04"))
          assert.deepStrictEqual(
            persisted.map(
              ({ line_id, item_id, quantity, unit_price, position, unit_of_measure }) => ({
                id: line_id,
                itemId: item_id,
                quantity,
                unitPrice: unit_price,
                position,
                unitOfMeasure: unit_of_measure,
                description: null,
                taxCodeId: null,
                netAmount: null,
                taxRate: null,
                taxAmount: null,
              }),
            ),
            [...order.lines].sort((left, right) => left.itemId.localeCompare(right.itemId)),
          )
          assert.strictEqual(
            (yield* procurement.getPurchaseOrder({
              principal,
              tenantId: tenant.id,
              purchaseOrderId: order.id,
            })).status,
            "draft",
          )
          assert.instanceOf(
            yield* Effect.flip(
              procurement.getPurchaseOrder({
                principal,
                tenantId: otherTenant.id,
                purchaseOrderId: order.id,
              }),
            ),
            PurchaseOrderNotFound,
          )
          assert.instanceOf(
            yield* Effect.flip(
              procurement.confirmPurchaseOrder({
                principal,
                tenantId: otherTenant.id,
                purchaseOrderId: order.id,
                idempotencyKey: "cross-tenant-confirmation",
              }),
            ),
            PurchaseOrderNotFound,
          )
          assert.instanceOf(
            yield* Effect.flip(
              procurement.cancelPurchaseOrder({
                principal,
                tenantId: otherTenant.id,
                purchaseOrderId: order.id,
              }),
            ),
            PurchaseOrderNotFound,
          )

          const confirmationInput = {
            principal,
            tenantId: tenant.id,
            purchaseOrderId: order.id,
            idempotencyKey: "purchase-order-confirmation",
          }

          const confirmed = yield* procurement.confirmPurchaseOrder(confirmationInput)
          const replayed = yield* procurement.confirmPurchaseOrder(confirmationInput)
          assert.strictEqual(confirmed.status, "confirmed")
          assert.isNotNull(confirmed.confirmedAt)
          assert.deepStrictEqual(replayed, confirmed)

          const [confirmationEvent] = yield* Effect.promise(
            () =>
              client<
                {
                  event_type: string
                  event_version: number
                  aggregate_type: string
                  aggregate_id: string
                  command_id: string
                  correlation_id: string
                  causation_id: string | null
                  idempotency_key: string
                  payload: {
                    purchaseOrderId: string
                    supplierAccountId: string
                    total: string
                    currency: string
                    taxTotal: string
                  }
                }[]
              >`
              select event_type, event_version, aggregate_type, aggregate_id,
                command_id, correlation_id, causation_id, idempotency_key, payload
              from messaging.event_outbox
              where tenant_id = ${tenant.id}
                and event_type = ${ProcurementPurchaseOrderConfirmedEvent.id}
                and aggregate_id = ${confirmed.id}
            `,
          )

          assert.deepStrictEqual(confirmationEvent, {
            event_type: ProcurementPurchaseOrderConfirmedEvent.id,
            event_version: ProcurementPurchaseOrderConfirmedEvent.version,
            aggregate_type: ProcurementPurchaseOrderConfirmedEvent.aggregateType,
            aggregate_id: confirmed.id,
            command_id: `procurement.purchase_order.confirm:${confirmationInput.idempotencyKey}`,
            correlation_id: `procurement.purchase_order:${confirmed.id}`,
            causation_id: null,
            idempotency_key: confirmationInput.idempotencyKey,
            payload: {
              purchaseOrderId: confirmed.id,
              supplierAccountId: confirmed.supplierAccountId,
              total: confirmed.total,
              currency: "IDR",
              taxTotal: "0.00",
            },
          })
          assert.strictEqual(
            (yield* Effect.promise(
              () =>
                client<{ count: string }[]>`
                select count(*)::text as count
                from messaging.event_outbox
                where tenant_id = ${tenant.id}
                  and event_type = ${ProcurementPurchaseOrderConfirmedEvent.id}
                  and aggregate_id = ${confirmed.id}
              `,
            ))[0]!.count,
            "1",
          )
          assert.deepStrictEqual(
            yield* procurement.getPurchaseOrder({
              principal,
              tenantId: tenant.id,
              purchaseOrderId: order.id,
            }),
            confirmed,
          )

          const confirmationRows = yield* Effect.promise(
            () =>
              client<
                {
                  status: string
                  confirmation_idempotency_key: string | null
                  confirmed_at: Date | null
                }[]
              >`
              select status, confirmation_idempotency_key, confirmed_at
              from procurement.purchase_orders
              where tenant_id = ${tenant.id} and id = ${order.id}
            `,
          )

          assert.strictEqual(confirmationRows[0]?.status, "confirmed")
          assert.strictEqual(
            confirmationRows[0]?.confirmation_idempotency_key,
            confirmationInput.idempotencyKey,
          )
          assert.isNotNull(confirmationRows[0]?.confirmed_at)

          const conflictingOrder = yield* procurement.createPurchaseOrder({
            principal,
            tenantId: tenant.id,
            supplierAccountId: account.id,
            currency: "IDR",
            lines: [{ itemId: uuidv7(), quantity: "1", unitPrice: "2.00" }],
          })

          assert.instanceOf(
            yield* Effect.flip(
              procurement.confirmPurchaseOrder({
                ...confirmationInput,
                purchaseOrderId: conflictingOrder.id,
              }),
            ),
            PurchaseOrderConfirmationIdempotencyConflict,
          )

          const concurrentOrder = yield* procurement.createPurchaseOrder({
            principal,
            tenantId: tenant.id,
            supplierAccountId: account.id,
            currency: "IDR",
            lines: [{ itemId: uuidv7(), quantity: "1", unitPrice: "3.00" }],
          })

          const concurrentInput = {
            principal,
            tenantId: tenant.id,
            purchaseOrderId: concurrentOrder.id,
            idempotencyKey: "concurrent-purchase-order-confirmation",
          }

          const concurrentResults = yield* Effect.all(
            [
              procurement.confirmPurchaseOrder(concurrentInput),
              procurement.confirmPurchaseOrder(concurrentInput),
            ],
            { concurrency: "unbounded" },
          )

          assert.strictEqual(concurrentResults[0].id, concurrentResults[1].id)
          assert.strictEqual(concurrentResults[0].confirmedAt, concurrentResults[1].confirmedAt)

          const concurrentCancellations = yield* Effect.all(
            [
              procurement.cancelPurchaseOrder({
                principal,
                tenantId: tenant.id,
                purchaseOrderId: concurrentOrder.id,
              }),
              procurement.cancelPurchaseOrder({
                principal,
                tenantId: tenant.id,
                purchaseOrderId: concurrentOrder.id,
              }),
            ],
            { concurrency: "unbounded" },
          )

          assert.strictEqual(concurrentCancellations[0].status, "cancelled")
          assert.deepStrictEqual(concurrentCancellations[0], concurrentCancellations[1])
          assert.instanceOf(
            yield* Effect.flip(procurement.confirmPurchaseOrder(concurrentInput)),
            PurchaseOrderInvalidState,
          )

          assert.instanceOf(
            yield* Effect.flip(
              procurement.createPurchaseOrder({
                principal,
                tenantId: tenant.id,
                supplierAccountId: otherAccount.id,
                currency: "IDR",
                lines: [{ itemId: uuidv7(), quantity: "1", unitPrice: "1.00" }],
              }),
            ),
            SupplierAccountNotFound,
          )

          const metadataOrder = yield* procurement.createPurchaseOrder({
            principal,
            tenantId: tenant.id,
            supplierAccountId: account.id,
            currency: "IDR",
            lines: [{ itemId: uuidv7(), quantity: "1", unitPrice: "4.00" }],
          })

          // The tax a confirmation needs, so only its key and time are missing below.
          yield* Effect.promise(
            () => client`
              update procurement.purchase_order_line_terms
              set net_amount = 4.00, tax_rate = 0, tax_amount = 0
              where tenant_id = ${tenant.id} and purchase_order_id = ${metadataOrder.id}
            `,
          )

          for (const mutation of [
            () =>
              client`
                  update procurement.purchase_orders
                  set confirmation_idempotency_key = 'orphaned-confirmation'
                  where tenant_id = ${tenant.id} and id = ${metadataOrder.id}
                `,
            () =>
              client`
                  update procurement.purchase_orders
                  set status = 'confirmed', tax_total = 0, grand_total = total,
                    issued_snapshot = jsonb_build_object(
                      'schemaVersion', 2, 'tenantId', tenant_id,
                      'source', jsonb_build_object('id', id), 'payload', '{}'::jsonb
                    )
                  where tenant_id = ${tenant.id} and id = ${metadataOrder.id}
                `,
          ]) {
            const failure = yield* postgresFailure(mutation)
            assert.strictEqual(postgresCode(failure), "23514")
            assert.strictEqual(
              postgresConstraint(failure),
              "purchase_orders_confirmation_metadata_check",
            )
          }

          const invalidDraftCancellation = yield* postgresFailure(
            () =>
              client`
              update procurement.purchase_orders
              set status = 'cancelled',
                confirmation_idempotency_key = 'invalid-draft-cancellation',
                confirmed_at = now()
              where tenant_id = ${tenant.id} and id = ${metadataOrder.id}
            `,
          )

          assert.strictEqual(postgresCode(invalidDraftCancellation), "23514")
          assert.strictEqual(
            postgresConstraint(invalidDraftCancellation),
            "purchase_order_state_transition_check",
          )
          yield* procurement.confirmPurchaseOrder({
            principal,
            tenantId: tenant.id,
            purchaseOrderId: metadataOrder.id,
            idempotencyKey: "metadata-order-confirmation",
          })

          const tamperedCancellation = yield* postgresFailure(
            () =>
              client`
              update procurement.purchase_orders
              set status = 'cancelled', total = 5.00
              where tenant_id = ${tenant.id} and id = ${metadataOrder.id}
            `,
          )

          assert.strictEqual(postgresCode(tamperedCancellation), "23514")
          assert.strictEqual(
            postgresConstraint(tamperedCancellation),
            "purchase_order_confirmed_immutable",
          )

          for (const status of ["confirmed", "cancelled"] as const) {
            const nonDraftInsert = yield* postgresFailure(
              () =>
                client`
                insert into procurement.purchase_orders
                  (tenant_id, supplier_account_id, status, confirmation_idempotency_key,
                    confirmed_at, total)
                values (
                  ${tenant.id}, ${account.id}, ${status}, ${`direct-${status}`}, now(), 0
                )
              `,
            )

            assert.strictEqual(postgresCode(nonDraftInsert), "23514")
            assert.strictEqual(
              postgresConstraint(nonDraftInsert),
              "purchase_order_state_transition_check",
            )
          }

          const invalidTransition = yield* postgresFailure(
            () =>
              client`
              update procurement.purchase_orders
              set status = 'draft', confirmation_idempotency_key = null, confirmed_at = null
              where tenant_id = ${tenant.id} and id = ${order.id}
            `,
          )

          assert.strictEqual(postgresCode(invalidTransition), "23514")
          assert.strictEqual(
            postgresConstraint(invalidTransition),
            "purchase_order_state_transition_check",
          )

          const immutableHeader = yield* postgresFailure(
            () =>
              client`
              update procurement.purchase_orders set total = 38.04
              where tenant_id = ${tenant.id} and id = ${order.id}
            `,
          )

          assert.strictEqual(postgresCode(immutableHeader), "23514")
          assert.strictEqual(
            postgresConstraint(immutableHeader),
            "purchase_order_confirmed_immutable",
          )

          for (const mutation of [
            () =>
              client`
                  update procurement.purchase_order_lines set unit_price = 20.00
                  where tenant_id = ${tenant.id} and purchase_order_id = ${order.id}
                `,
            () =>
              client`
                  insert into procurement.purchase_order_lines
                    (tenant_id, purchase_order_id, item_id, quantity, unit_price)
                  values (${tenant.id}, ${order.id}, ${uuidv7()}, 1, 1.00)
                `,
            () =>
              client`
                  delete from procurement.purchase_order_lines
                  where tenant_id = ${tenant.id} and purchase_order_id = ${order.id}
                `,
          ]) {
            const failure = yield* postgresFailure(mutation)
            assert.strictEqual(postgresCode(failure), "23514")
            assert.strictEqual(
              postgresConstraint(failure),
              "purchase_order_confirmed_lines_immutable",
            )
          }

          const cancelled = yield* procurement.cancelPurchaseOrder({
            principal,
            tenantId: tenant.id,
            purchaseOrderId: order.id,
          })

          const replayedCancellation = yield* procurement.cancelPurchaseOrder({
            principal,
            tenantId: tenant.id,
            purchaseOrderId: order.id,
          })

          assert.strictEqual(cancelled.status, "cancelled")
          assert.strictEqual(cancelled.confirmedAt, confirmed.confirmedAt)
          assert.deepStrictEqual(replayedCancellation, cancelled)
          assert.deepStrictEqual(
            yield* procurement.getPurchaseOrder({
              principal,
              tenantId: tenant.id,
              purchaseOrderId: order.id,
            }),
            cancelled,
          )
          assert.instanceOf(
            yield* Effect.flip(procurement.confirmPurchaseOrder(confirmationInput)),
            PurchaseOrderInvalidState,
          )

          const cancellationRows = yield* Effect.promise(
            () =>
              client<
                {
                  status: string
                  confirmation_idempotency_key: string | null
                  confirmed_at: Date | null
                }[]
              >`
              select status, confirmation_idempotency_key, confirmed_at
              from procurement.purchase_orders
              where tenant_id = ${tenant.id} and id = ${order.id}
            `,
          )

          assert.strictEqual(cancellationRows[0]?.status, "cancelled")
          assert.strictEqual(
            cancellationRows[0]?.confirmation_idempotency_key,
            confirmationInput.idempotencyKey,
          )
          assert.strictEqual(cancellationRows[0]?.confirmed_at, confirmationRows[0]?.confirmed_at)

          for (const status of ["draft", "confirmed"] as const) {
            const invalidCancelledTransition = yield* postgresFailure(
              () =>
                client`
                update procurement.purchase_orders set status = ${status}
                where tenant_id = ${tenant.id} and id = ${order.id}
              `,
            )

            assert.strictEqual(postgresCode(invalidCancelledTransition), "23514")
            assert.strictEqual(
              postgresConstraint(invalidCancelledTransition),
              "purchase_order_state_transition_check",
            )
          }

          for (const mutation of [
            () =>
              client`
                  update procurement.purchase_orders set total = 38.04
                  where tenant_id = ${tenant.id} and id = ${order.id}
                `,
            () =>
              client`
                  delete from procurement.purchase_orders
                  where tenant_id = ${tenant.id} and id = ${order.id}
                `,
          ]) {
            const failure = yield* postgresFailure(mutation)
            assert.strictEqual(postgresCode(failure), "23514")
            assert.strictEqual(postgresConstraint(failure), "purchase_order_confirmed_immutable")
          }

          for (const mutation of [
            () =>
              client`
                  update procurement.purchase_order_lines set unit_price = 20.00
                  where tenant_id = ${tenant.id} and purchase_order_id = ${order.id}
                `,
            () =>
              client`
                  insert into procurement.purchase_order_lines
                    (tenant_id, purchase_order_id, item_id, quantity, unit_price)
                  values (${tenant.id}, ${order.id}, ${uuidv7()}, 1, 1.00)
                `,
            () =>
              client`
                  delete from procurement.purchase_order_lines
                  where tenant_id = ${tenant.id} and purchase_order_id = ${order.id}
                `,
          ]) {
            const failure = yield* postgresFailure(mutation)
            assert.strictEqual(postgresCode(failure), "23514")
            assert.strictEqual(
              postgresConstraint(failure),
              "purchase_order_confirmed_lines_immutable",
            )
          }

          const constraintOrder = yield* procurement.createPurchaseOrder({
            principal,
            tenantId: tenant.id,
            supplierAccountId: account.id,
            currency: "IDR",
            lines: [{ itemId: uuidv7(), quantity: "1", unitPrice: "5.00" }],
          })

          for (const [quantity, unitPrice, constraint] of [
            ["0", "1.00", "purchase_order_lines_quantity_check"],
            ["1", "-1.00", "purchase_order_lines_unit_price_check"],
          ] as const) {
            const failure = yield* postgresFailure(
              () =>
                client`
                insert into procurement.purchase_order_lines
                  (tenant_id, purchase_order_id, item_id, quantity, unit_price)
                values (${tenant.id}, ${constraintOrder.id}, ${uuidv7()}, ${quantity}, ${unitPrice})
              `,
            )

            assert.strictEqual(postgresCode(failure), "23514")
            assert.strictEqual(postgresConstraint(failure), constraint)
          }

          const invalidDraftTotal = yield* postgresFailure(() =>
            client.begin(async (transaction) => {
              await transaction`
                update procurement.purchase_orders
                set total = 6.00
                where tenant_id = ${tenant.id} and id = ${constraintOrder.id}
              `
            }),
          )

          assert.strictEqual(postgresCode(invalidDraftTotal), "23514")
          assert.strictEqual(
            postgresConstraint(invalidDraftTotal),
            "purchase_order_draft_total_consistent",
          )

          const inconsistentTotal = yield* postgresFailure(() =>
            client.begin(async (transaction) => {
              const [inconsistentOrder] = await transaction<{ id: string }[]>`
                insert into procurement.purchase_orders
                  (tenant_id, supplier_account_id, total, currency, legal_entity_id)
                values (${tenant.id}, ${account.id}, 11.00, 'IDR', ${relationship.legalEntityId})
                returning id
              `

              await transaction`
                with line as (
                  insert into procurement.purchase_order_lines
                    (tenant_id, purchase_order_id, item_id, quantity, unit_price, position,
                     unit_of_measure)
                  values (${tenant.id}, ${inconsistentOrder!.id}, ${uuidv7()}, 1, 10.00, 1, 'PCS')
                  returning id
                )
                insert into procurement.purchase_order_line_terms
                  (tenant_id, purchase_order_id, purchase_order_line_id, net_amount, tax_rate,
                   tax_amount)
                select ${tenant.id}, ${inconsistentOrder!.id}, id, 10.00, 0, 0 from line
              `
              await transaction`
                update procurement.purchase_orders
                set status = 'confirmed',
                  tax_total = 0,
                  grand_total = total,
                  issued_snapshot = jsonb_build_object(
                      'schemaVersion', 2, 'tenantId', tenant_id,
                      'source', jsonb_build_object('id', id), 'payload', '{}'::jsonb
                    ),
                  confirmation_idempotency_key = 'inconsistent-confirmation',
                  confirmed_at = now()
                where tenant_id = ${tenant.id} and id = ${inconsistentOrder!.id}
              `
              await transaction`set constraints all immediate`
            }),
          )

          assert.strictEqual(postgresCode(inconsistentTotal), "23514")
          assert.strictEqual(
            postgresConstraint(inconsistentTotal),
            "purchase_order_confirmed_total_consistent",
          )

          const beforeRollback = yield* Effect.promise(
            () =>
              client<{ count: number }[]>`
              select count(*)::integer as count
              from procurement.purchase_orders
              where tenant_id = ${tenant.id} and supplier_account_id = ${account.id}
            `,
          )

          yield* Effect.promise(
            () =>
              client`
              create function procurement.reject_test_purchase_order_line()
              returns trigger language plpgsql as $$
              begin
                raise exception 'injected purchase order line failure';
              end
              $$
            `,
          )
          yield* Effect.promise(
            () =>
              client`
              create trigger reject_test_purchase_order_line
              before insert on procurement.purchase_order_lines
              for each row execute function procurement.reject_test_purchase_order_line()
            `,
          )
          assert.instanceOf(
            yield* Effect.flip(
              procurement.createPurchaseOrder({
                principal,
                tenantId: tenant.id,
                supplierAccountId: account.id,
                currency: "IDR",
                lines: [
                  {
                    itemId: uuidv7(),
                    quantity: "1",
                    unitPrice: "1.00",
                  },
                ],
              }),
            ),
            DatabaseFailure,
          )

          const afterRollback = yield* Effect.promise(
            () =>
              client<{ count: number }[]>`
              select count(*)::integer as count
              from procurement.purchase_orders
              where tenant_id = ${tenant.id} and supplier_account_id = ${account.id}
            `,
          )

          assert.strictEqual(afterRollback[0]?.count, beforeRollback[0]?.count)
        }).pipe(Effect.provide(authorizationLayer))
      }),
    ),
)

// [PRC-RCPT-1]
it.effect.skipIf(databaseUrl === undefined)(
  "receives a confirmed purchase order atomically with Inventory",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const database = makePostgresDatabase(client)

        const userAccountService = yield* makeUserAccountService.pipe(
          Effect.provideService(Database, database),
        )

        const auth = yield* makeAuthService.pipe(
          Effect.provideService(Database, database),
          Effect.provide(WebCryptoLive),
          Effect.provideService(UserAccountService, userAccountService),
        )

        const tenant = yield* auth.createTenant({ slug: `receipt-${uuidv7()}` })

        const authorizationLayer = makeAuthorizationTestLayer(
          [
            PartyCapabilities.partyCreate,
            PartyCapabilities.legalEntityCreate,
            PartyCapabilities.partyRoleAssign,
            PartyCapabilities.partyRelationshipCreate,
            PartyCapabilities.partyRelationshipRead,
            PartyCapabilities.partyRead,
            ProcurementCapabilities.supplierAccountCreate,
            ProcurementCapabilities.purchaseOrderCreate,
            ProcurementCapabilities.purchaseOrderConfirm,
            ProcurementCapabilities.purchaseOrderRead,
            ProcurementCapabilities.purchaseOrderCancel,
            ProcurementCapabilities.purchaseReceiptReceive,
            InventoryCapabilities.warehouseCreate,
            InventoryCapabilities.itemCreate,
            InventoryCapabilities.stockReceive,
          ].map((capability) => ({
            userAccountId: principal.userAccountId,
            tenantId: tenant.id,
            capability,
          })),
        )

        yield* Effect.gen(function* () {
          const authorization = yield* AuthorizationService

          const requirements = Layer.merge(
            Layer.succeed(Database, database),
            Layer.succeed(AuthorizationService, authorization),
          )

          const party = yield* Effect.provide(makePartyService, requirements)

          const messaging = yield* makeMessagingService.pipe(
            Effect.provideService(Database, database),
          )

          const inventory = yield* Effect.provide(
            makeInventoryService,
            Layer.merge(requirements, Layer.succeed(MessagingService, messaging)),
          )

          const procurement = yield* Effect.provide(
            makeProcurementService,
            Layer.mergeAll(
              requirements,
              Layer.succeed(PartyService, party),
              Layer.succeed(MessagingService, messaging),
              noOrderLayout,
              NumberingLive.pipe(Layer.provide(requirements)),
              rupiahBaseCurrency,
              untaxedPieces,
            ),
          )

          const owner = yield* party.create({
            principal,
            tenantId: tenant.id,
            kind: "organization",
            name: "Buying Legal Entity",
          })

          const legalEntity = yield* party.createLegalEntity({
            principal,
            tenantId: tenant.id,
            organizationId: owner.id,
          })

          const supplier = yield* party.create({
            principal,
            tenantId: tenant.id,
            kind: "organization",
            name: "Supplier",
          })

          yield* party.assignRole({
            principal,
            tenantId: tenant.id,
            partyId: supplier.id,
            role: "supplier",
          })

          const relationship = yield* party.createRelationship({
            principal,
            tenantId: tenant.id,
            partyId: supplier.id,
            legalEntityId: legalEntity.id,
            kind: "supplier",
          })

          const supplierAccount = yield* procurement.createSupplierAccount({
            principal,
            tenantId: tenant.id,
            supplierRelationshipId: relationship.id,
          })

          const warehouse = yield* inventory.createWarehouse({
            principal,
            tenantId: tenant.id,
            legalEntityId: legalEntity.id,
            name: "Receipt Warehouse",
          })

          const item = yield* inventory.createItem({
            principal,
            tenantId: tenant.id,
            sku: "receipt-item",
            name: "Receipt Item",
          })

          const order = yield* procurement.createPurchaseOrder({
            principal,
            tenantId: tenant.id,
            supplierAccountId: supplierAccount.id,
            currency: "IDR",
            lines: [{ itemId: item.id, quantity: "3", unitPrice: "1.00" }],
          })

          const draftOrderReceipt = yield* postgresFailure(
            () =>
              client`
              insert into procurement.purchase_receipts
                (tenant_id, purchase_order_id, warehouse_id, idempotency_key)
              values
                (${tenant.id}, ${order.id}, ${warehouse.id}, 'draft-order-receipt')
            `,
          )

          assert.strictEqual(postgresCode(draftOrderReceipt), "23514")
          assert.strictEqual(
            postgresConstraint(draftOrderReceipt),
            "purchase_receipt_order_state_check",
          )

          // A draft line can change and go; the receipt trigger failed on both at commit before.
          yield* Effect.promise(() =>
            client.begin(async (transaction) => {
              await transaction`update procurement.purchase_order_lines set quantity = quantity
                where purchase_order_id = ${order.id}`

              const [added] = await transaction<{ id: string }[]>`
                insert into procurement.purchase_order_lines
                  (tenant_id, purchase_order_id, item_id, quantity, unit_price)
                values (${tenant.id}, ${order.id}, ${item.id}, 5, 1)
                returning id
              `

              await transaction`delete from procurement.purchase_order_lines where id = ${added!.id}`
            }),
          )

          const confirmed = yield* procurement.confirmPurchaseOrder({
            principal,
            tenantId: tenant.id,
            purchaseOrderId: order.id,
            idempotencyKey: "receipt-confirmation",
          })

          const lineId = confirmed.lines[0]!.id

          const receiptInput = {
            principal,
            tenantId: tenant.id,
            purchaseOrderId: confirmed.id,
            warehouseId: warehouse.id,
            idempotencyKey: "receipt-1",
            lines: [{ purchaseOrderLineId: lineId, quantity: "1" }],
          }

          const first = yield* Effect.provideService(
            procurement.receivePurchaseOrder(receiptInput),
            InventoryService,
            inventory,
          )

          assert.deepStrictEqual(
            yield* procurement.listPurchaseReceipts({
              principal,
              tenantId: tenant.id,
              purchaseOrderId: confirmed.id,
            }),
            [first],
          )

          const cancelledOrderWithReceipt = yield* postgresFailure(
            () =>
              client`
              update procurement.purchase_orders
              set status = 'cancelled', updated_at = now()
              where tenant_id = ${tenant.id} and id = ${confirmed.id}
            `,
          )

          assert.strictEqual(postgresCode(cancelledOrderWithReceipt), "23514")
          assert.strictEqual(
            postgresConstraint(cancelledOrderWithReceipt),
            "purchase_order_receipt_state_check",
          )

          const changedReceipt = yield* postgresFailure(
            () =>
              client`
              update procurement.purchase_receipts
              set idempotency_key = 'edited-receipt'
              where tenant_id = ${tenant.id} and id = ${first.id}
            `,
          )

          assert.strictEqual(postgresCode(changedReceipt), "23514")
          assert.strictEqual(postgresConstraint(changedReceipt), "purchase_receipt_facts_immutable")

          const changedReceiptLine = yield* postgresFailure(
            () =>
              client`
              update procurement.purchase_receipt_lines
              set quantity = 2
              where tenant_id = ${tenant.id} and receipt_id = ${first.id}
                and purchase_order_line_id = ${lineId}
            `,
          )

          assert.strictEqual(postgresCode(changedReceiptLine), "23514")
          assert.strictEqual(
            postgresConstraint(changedReceiptLine),
            "purchase_receipt_facts_immutable",
          )

          const deletedReceiptLine = yield* postgresFailure(
            () =>
              client`
              delete from procurement.purchase_receipt_lines
              where tenant_id = ${tenant.id} and receipt_id = ${first.id}
                and purchase_order_line_id = ${lineId}
            `,
          )

          assert.strictEqual(postgresCode(deletedReceiptLine), "23514")
          assert.strictEqual(
            postgresConstraint(deletedReceiptLine),
            "purchase_receipt_facts_immutable",
          )

          const deletedReceipt = yield* postgresFailure(
            () =>
              client`
              delete from procurement.purchase_receipts
              where tenant_id = ${tenant.id} and id = ${first.id}
            `,
          )

          assert.strictEqual(postgresCode(deletedReceipt), "23514")
          assert.strictEqual(postgresConstraint(deletedReceipt), "purchase_receipt_facts_immutable")

          const invalidWarehouseReceipt = yield* postgresFailure(
            () =>
              client`
              insert into procurement.purchase_receipts
                (tenant_id, purchase_order_id, warehouse_id, idempotency_key)
              values
                (${tenant.id}, ${confirmed.id}, ${uuidv7()}, 'invalid-warehouse')
            `,
          )

          assert.strictEqual(postgresCode(invalidWarehouseReceipt), "23503")
          assert.strictEqual(
            postgresConstraint(invalidWarehouseReceipt),
            "purchase_receipts_tenant_warehouse_fkey",
          )

          const otherItem = yield* inventory.createItem({
            principal,
            tenantId: tenant.id,
            sku: "receipt-other-item",
            name: "Receipt Other Item",
          })

          const otherOrder = yield* procurement.createPurchaseOrder({
            principal,
            tenantId: tenant.id,
            supplierAccountId: supplierAccount.id,
            currency: "IDR",
            lines: [{ itemId: otherItem.id, quantity: "1", unitPrice: "1.00" }],
          })

          const otherConfirmed = yield* procurement.confirmPurchaseOrder({
            principal,
            tenantId: tenant.id,
            purchaseOrderId: otherOrder.id,
            idempotencyKey: "other-receipt-confirmation",
          })

          const otherLineId = otherConfirmed.lines[0]!.id

          const mismatchedReceiptOrder = yield* postgresFailure(() =>
            client.begin(async (transaction) => {
              const [receipt] = await transaction<{ id: string }[]>`
                insert into procurement.purchase_receipts
                  (tenant_id, purchase_order_id, warehouse_id, idempotency_key)
                values
                  (${tenant.id}, ${confirmed.id}, ${warehouse.id}, 'direct-mismatched-receipt')
                returning id
              `

              await transaction`
                insert into procurement.purchase_receipt_lines
                  (tenant_id, receipt_id, purchase_order_id, purchase_order_line_id,
                   item_id, quantity, unit_of_measure)
                values
                  (${tenant.id}, ${receipt!.id}, ${otherConfirmed.id}, ${otherLineId},
                   ${otherItem.id}, 1, 'EA')
              `
            }),
          )

          assert.strictEqual(postgresCode(mismatchedReceiptOrder), "23503")
          assert.strictEqual(
            postgresConstraint(mismatchedReceiptOrder),
            "purchase_receipt_lines_tenant_receipt_order_fkey",
          )

          const mismatchedReceiptItem = yield* postgresFailure(() =>
            client.begin(async (transaction) => {
              const [receipt] = await transaction<{ id: string }[]>`
                insert into procurement.purchase_receipts
                  (tenant_id, purchase_order_id, warehouse_id, idempotency_key)
                values
                  (${tenant.id}, ${confirmed.id}, ${warehouse.id}, 'direct-mismatched-item')
                returning id
              `

              await transaction`
                insert into procurement.purchase_receipt_lines
                  (tenant_id, receipt_id, purchase_order_id, purchase_order_line_id,
                   item_id, quantity, unit_of_measure)
                values
                  (${tenant.id}, ${receipt!.id}, ${confirmed.id}, ${lineId},
                   ${uuidv7()}, 1, 'EA')
              `
            }),
          )

          assert.strictEqual(
            postgresConstraint(mismatchedReceiptItem),
            "purchase_receipt_lines_tenant_order_line_item_fkey",
          )

          const invalidReceiptUnit = yield* postgresFailure(() =>
            client.begin(async (transaction) => {
              const [receipt] = await transaction<{ id: string }[]>`
                insert into procurement.purchase_receipts
                  (tenant_id, purchase_order_id, warehouse_id, idempotency_key)
                values
                  (${tenant.id}, ${confirmed.id}, ${warehouse.id}, 'direct-invalid-unit')
                returning id
              `

              await transaction`
                insert into procurement.purchase_receipt_lines
                  (tenant_id, receipt_id, purchase_order_id, purchase_order_line_id,
                   item_id, quantity, unit_of_measure)
                values
                  (${tenant.id}, ${receipt!.id}, ${confirmed.id}, ${lineId},
                   ${item.id}, 1, 'A B')
              `
            }),
          )

          assert.strictEqual(postgresCode(invalidReceiptUnit), "23514")
          assert.strictEqual(
            postgresConstraint(invalidReceiptUnit),
            "purchase_receipt_lines_unit_of_measure_check",
          )

          const replay = yield* Effect.provideService(
            procurement.receivePurchaseOrder(receiptInput),
            InventoryService,
            inventory,
          )

          assert.deepStrictEqual(replay, first)

          const second = yield* Effect.provideService(
            procurement.receivePurchaseOrder({
              ...receiptInput,
              idempotencyKey: "receipt-2",
              lines: [{ purchaseOrderLineId: lineId, quantity: "2" }],
            }),
            InventoryService,
            inventory,
          )

          assert.strictEqual(second.lines[0]?.quantity, "2")

          const overReceipt = yield* postgresFailure(() =>
            client.begin(async (transaction) => {
              const [receipt] = await transaction<{ id: string }[]>`
                insert into procurement.purchase_receipts
                  (tenant_id, purchase_order_id, warehouse_id, idempotency_key)
                values
                  (${tenant.id}, ${confirmed.id}, ${warehouse.id}, 'direct-over-receipt')
                returning id
              `

              await transaction`
                insert into procurement.purchase_receipt_lines
                  (tenant_id, receipt_id, purchase_order_id, purchase_order_line_id,
                   item_id, quantity, unit_of_measure)
                values
                  (${tenant.id}, ${receipt!.id}, ${confirmed.id}, ${lineId},
                   ${item.id}, 1, 'EA')
              `
            }),
          )

          assert.strictEqual(postgresCode(overReceipt), "23514")
          assert.strictEqual(
            postgresConstraint(overReceipt),
            "purchase_receipt_lines_ordered_quantity_check",
          )

          assert.instanceOf(
            yield* Effect.flip(
              Effect.provideService(
                procurement.receivePurchaseOrder({
                  ...receiptInput,
                  idempotencyKey: "receipt-3",
                }),
                InventoryService,
                inventory,
              ),
            ),
            PurchaseReceiptQuantityExceeded,
          )
          assert.instanceOf(
            yield* Effect.flip(
              procurement.cancelPurchaseOrder({
                principal,
                tenantId: tenant.id,
                purchaseOrderId: confirmed.id,
              }),
            ),
            PurchaseOrderHasReceipts,
          )

          const persistedReceipts = yield* Effect.promise(
            () =>
              client<{ id: string; count: string }[]>`
              select pr.id, count(prl.id)::text as count
              from procurement.purchase_receipts pr
              left join procurement.purchase_receipt_lines prl
                on prl.tenant_id = pr.tenant_id and prl.receipt_id = pr.id
              where pr.tenant_id = ${tenant.id} and pr.purchase_order_id = ${confirmed.id}
              group by pr.id
              order by pr.id
            `,
          )

          assert.strictEqual(persistedReceipts.length, 2)
          assert.deepStrictEqual(
            persistedReceipts.map((row) => row.count),
            ["1", "1"],
          )

          const movements = yield* Effect.promise(
            () =>
              client<{ reference_id: string | null; quantity: string }[]>`
              select reference_id, quantity::text
              from inventory.movements
              where tenant_id = ${tenant.id} and item_id = ${item.id}
                and kind = 'receipt'
              order by created_at
            `,
          )

          assert.deepStrictEqual(movements.map((row) => row.quantity).toSorted(), ["1", "2"])
          assert.deepStrictEqual(
            movements.map((row) => row.reference_id).sort(),
            persistedReceipts.map((row) => row.id).sort(),
          )

          const balance = yield* Effect.promise(
            () =>
              client<{ on_hand: string }[]>`
              select on_hand::text
              from inventory.stock_balances
              where tenant_id = ${tenant.id} and warehouse_id = ${warehouse.id}
                and item_id = ${item.id}
            `,
          )

          assert.strictEqual(balance[0]?.on_hand, "3")

          const missingItemOrder = yield* procurement.createPurchaseOrder({
            principal,
            tenantId: tenant.id,
            supplierAccountId: supplierAccount.id,
            currency: "IDR",
            lines: [{ itemId: uuidv7(), quantity: "1", unitPrice: "1.00" }],
          })

          const missingItemConfirmed = yield* procurement.confirmPurchaseOrder({
            principal,
            tenantId: tenant.id,
            purchaseOrderId: missingItemOrder.id,
            idempotencyKey: "missing-item-confirmation",
          })

          assert.instanceOf(
            yield* Effect.flip(
              Effect.provideService(
                procurement.receivePurchaseOrder({
                  principal,
                  tenantId: tenant.id,
                  purchaseOrderId: missingItemConfirmed.id,
                  warehouseId: warehouse.id,
                  idempotencyKey: "missing-item-receipt",
                  lines: [
                    {
                      purchaseOrderLineId: missingItemConfirmed.lines[0]!.id,
                      quantity: "1",
                    },
                  ],
                }),
                InventoryService,
                inventory,
              ),
            ),
            PurchaseReceiptInventoryReferenceNotFound,
          )

          const missingItemReceipts = yield* Effect.promise(
            () =>
              client<{ count: string }[]>`
              select count(*)::text as count
              from procurement.purchase_receipts
              where tenant_id = ${tenant.id} and purchase_order_id = ${missingItemConfirmed.id}
            `,
          )

          assert.strictEqual(missingItemReceipts[0]?.count, "0")
        }).pipe(Effect.provide(authorizationLayer))
      }),
    ),
)
