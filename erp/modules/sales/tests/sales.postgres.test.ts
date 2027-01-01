import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { Database, DatabaseFailure, uuidv7 } from "../../../../framework/foundation/mod.ts"
import { makePostgresDatabase } from "../../../../framework/platform/mod.ts"
import { LARGE_FINANCIAL_MAJOR } from "../../../../tests/support/financial-ledger-conformance.ts"
import {
  bindCustomerToLegalEntity,
  seedLegalEntity,
} from "../../../../tests/support/erp-fixture.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import {
  AuthorizationService,
  makeAuthorizationTestLayer,
} from "../../../../framework/modules/authorization/mod.ts"
import {
  makeMessagingService,
  MessagingService,
} from "../../../../framework/modules/messaging/mod.ts"
import {
  CustomerNotFound,
  makeSalesService,
  QuotationCustomerMismatch,
  SalesCapabilities,
  SalesOrderConfirmationIdempotencyConflict,
  SalesOrderConfirmedEvent,
  SalesOrderNotFound,
} from "../mod.ts"
import { postgresCode, postgresConstraint } from "../../../../tests/support/postgres-error.ts"

const databaseUrl = process.env["DATABASE_URL"]
const principal = { userAccountId: "sales-postgres", sessionId: "session" }

const postgresFailure = <A>(effect: () => Promise<A>) =>
  Effect.tryPromise({ try: effect, catch: (cause) => cause }).pipe(Effect.flip)

const capabilities = [
  SalesCapabilities.customerCreate,
  SalesCapabilities.customerRead,
  SalesCapabilities.quotationCreate,
  SalesCapabilities.quotationRead,
  SalesCapabilities.orderCreate,
  SalesCapabilities.orderConfirm,
  SalesCapabilities.orderRead,
  SalesCapabilities.orderCancel,
] as const

// [SAL-ORDER-2]
it.effect.skipIf(databaseUrl === undefined)(
  "order confirmation atomic publication preserves replay and rollback",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const database = makePostgresDatabase(client)

        const [tenant] = yield* Effect.promise(
          () =>
            client<{ id: string }[]>`
            insert into auth.tenants (slug) values (${uuidv7()}) returning id
          `,
        )

        const [otherTenant] = yield* Effect.promise(
          () =>
            client<{ id: string }[]>`
            insert into auth.tenants (slug) values (${uuidv7()}) returning id
          `,
        )

        const authorizationLayer = makeAuthorizationTestLayer(
          [tenant!.id, otherTenant!.id].flatMap((tenantId) =>
            capabilities.map((capability) => ({
              userAccountId: principal.userAccountId,
              tenantId,
              capability,
            })),
          ),
        )

        yield* Effect.gen(function* () {
          const authorization = yield* AuthorizationService

          const messaging = yield* makeMessagingService.pipe(
            Effect.provideService(Database, database),
          )

          const requirements = Layer.mergeAll(
            Layer.succeed(Database, database),
            Layer.succeed(AuthorizationService, authorization),
            Layer.succeed(MessagingService, messaging),
          )

          const sales = yield* Effect.provide(makeSalesService, requirements)

          const customer = yield* sales.createCustomer({
            principal,
            tenantId: tenant!.id,
            name: "Sales Customer",
            email: "sales-postgres@example.test",
          })

          const { legalEntityId } = yield* Effect.promise(() =>
            seedLegalEntity(client, tenant!.id, "Sales Trading"),
          )

          yield* bindCustomerToLegalEntity(client, {
            tenantId: tenant!.id,
            customerId: customer.id,
            legalEntityId,
          })

          const mismatchedCustomer = yield* sales.createCustomer({
            principal,
            tenantId: tenant!.id,
            name: "Mismatched Sales Customer",
            email: "mismatched-sales@example.test",
          })

          const quotation = yield* sales.createQuotation({
            principal,
            tenantId: tenant!.id,
            customerId: customer.id,
            total: "10.00",
          })

          const mismatch = yield* Effect.flip(
            sales.createOrder({
              currency: "IDR",
              principal,
              tenantId: tenant!.id,
              customerId: mismatchedCustomer.id,
              quotationId: quotation.id,
              lines: [{ itemId: uuidv7(), quantity: "1", unitPrice: "10.00" }],
            }),
          )

          assert.instanceOf(mismatch, QuotationCustomerMismatch)

          const order = yield* sales.createOrder({
            currency: "IDR",
            principal,
            tenantId: tenant!.id,
            customerId: customer.id,
            lines: [
              {
                itemId: uuidv7(),
                quantity: "1",
                unitPrice: LARGE_FINANCIAL_MAJOR,
              },
            ],
          })

          const invalidDraftTotal = yield* postgresFailure(() =>
            client.begin(async (transaction) => {
              await transaction`
                update sales.orders
                set total = 0
                where tenant_id = ${tenant!.id} and id = ${order.id}
              `
            }),
          )

          assert.strictEqual(postgresCode(invalidDraftTotal), "23514")
          assert.strictEqual(
            postgresConstraint(invalidDraftTotal),
            "sales_draft_order_total_consistent",
          )

          const aggregateOverflow = yield* Effect.flip(
            sales.createOrder({
              currency: "IDR",
              principal,
              tenantId: tenant!.id,
              customerId: customer.id,
              lines: [
                {
                  itemId: uuidv7(),
                  quantity: "1000000000000000000",
                  unitPrice: "1.00",
                },
              ],
            }),
          )

          assert.instanceOf(aggregateOverflow, Schema.SchemaError)

          const otherCustomer = yield* sales.createCustomer({
            principal,
            tenantId: otherTenant!.id,
            name: "Other Sales Customer",
            email: "other-sales-postgres@example.test",
          })

          const other = yield* Effect.promise(() =>
            seedLegalEntity(client, otherTenant!.id, "Other Sales Trading"),
          )

          yield* bindCustomerToLegalEntity(client, {
            tenantId: otherTenant!.id,
            customerId: otherCustomer.id,
            legalEntityId: other.legalEntityId,
          })

          const otherOrder = yield* sales.createOrder({
            currency: "IDR",
            principal,
            tenantId: otherTenant!.id,
            customerId: otherCustomer.id,
            lines: [{ itemId: uuidv7(), quantity: "1", unitPrice: "100.00" }],
          })

          const sameKeyDifferentTenant = "same-key-different-tenant"

          const input = {
            principal,
            tenantId: tenant!.id,
            orderId: order.id,
            commandId: "sales-confirm-command",
            correlationId: "sales-confirm-correlation",
            causationId: null,
            idempotencyKey: sameKeyDifferentTenant,
          }

          assert.instanceOf(
            yield* Effect.flip(
              sales.confirmOrder({
                ...input,
                tenantId: otherTenant!.id,
                orderId: order.id,
                commandId: "foreign-sales-confirm-command",
                correlationId: "foreign-sales-confirm-correlation",
              }),
            ),
            SalesOrderNotFound,
          )
          const confirmed = yield* sales.confirmOrder(input)
          assert.instanceOf(
            yield* Effect.flip(
              sales.cancelConfirmedOrder({
                principal,
                tenantId: otherTenant!.id,
                orderId: order.id,
              }),
            ),
            SalesOrderNotFound,
          )

          const confirmedTotal = yield* database.withTransaction(
            sales.getConfirmedOrderTotal({
              principal,
              tenantId: tenant!.id,
              orderId: confirmed.id,
            }),
          )

          assert.strictEqual(confirmedTotal, LARGE_FINANCIAL_MAJOR)

          const otherConfirmed = yield* sales.confirmOrder({
            principal,
            tenantId: otherTenant!.id,
            orderId: otherOrder.id,
            commandId: "other-sales-confirm-command",
            correlationId: "other-sales-confirm-correlation",
            causationId: null,
            idempotencyKey: sameKeyDifferentTenant,
          })

          const repeated = yield* sales.confirmOrder(input)

          assert.strictEqual(confirmed.status, "confirmed")
          assert.strictEqual(otherConfirmed.status, "confirmed")
          assert.strictEqual(confirmed.id, repeated.id)
          assert.notStrictEqual(confirmed.id, otherConfirmed.id)
          assert.strictEqual(otherConfirmed.tenantId, otherTenant!.id)

          const rows = yield* Effect.promise(
            () =>
              client<{ status: string; confirmation_idempotency_key: string }[]>`
              select status, confirmation_idempotency_key
              from sales.orders
              where tenant_id = ${tenant!.id} and id = ${order.id}
            `,
          )

          assert.strictEqual(rows[0]?.status, "confirmed")
          assert.strictEqual(rows[0]?.confirmation_idempotency_key, input.idempotencyKey)

          const events = yield* Effect.promise(
            () =>
              client<
                {
                  id: string
                  event_type: string
                  event_version: number
                  aggregate_type: string
                  command_id: string
                  correlation_id: string
                  causation_id: string | null
                  idempotency_key: string
                  payload: unknown
                }[]
              >`
              select id, event_type, event_version, aggregate_type, command_id, correlation_id,
                causation_id, idempotency_key, payload
              from messaging.event_outbox
              where tenant_id = ${tenant!.id} and event_type = ${SalesOrderConfirmedEvent.id}
            `,
          )

          assert.strictEqual(events.length, 1)

          const sameKeyEvents = yield* Effect.promise(
            () =>
              client<{ tenant_id: string; count: number }[]>`
              select tenant_id, count(*)::integer as count
              from messaging.event_outbox
              where event_type = ${SalesOrderConfirmedEvent.id}
                and idempotency_key = ${sameKeyDifferentTenant}
              group by tenant_id
              order by tenant_id
            `,
          )

          assert.deepStrictEqual(
            sameKeyEvents.map((row) => row.count),
            [1, 1],
          )
          yield* Schema.decodeUnknownEffect(SalesOrderConfirmedEvent.payloadSchema)(
            events[0]?.payload,
          )
          assert.notStrictEqual(events[0]?.id, order.id)
          assert.deepStrictEqual(events[0], {
            id: events[0]!.id,
            event_type: SalesOrderConfirmedEvent.id,
            event_version: SalesOrderConfirmedEvent.version,
            aggregate_type: SalesOrderConfirmedEvent.aggregateType,
            command_id: input.commandId,
            correlation_id: input.correlationId,
            causation_id: input.causationId,
            idempotency_key: input.idempotencyKey,
            payload: { orderId: order.id, total: LARGE_FINANCIAL_MAJOR },
          })

          const rollbackOrder = yield* sales.createOrder({
            currency: "IDR",
            principal,
            tenantId: tenant!.id,
            customerId: customer.id,
            lines: [{ itemId: uuidv7(), quantity: "1", unitPrice: "25.00" }],
          })

          assert.instanceOf(
            yield* Effect.flip(
              sales.confirmOrder({
                ...input,
                orderId: rollbackOrder.id,
                commandId: "sales-confirm-shared-key-command",
                correlationId: "sales-confirm-shared-key-correlation",
              }),
            ),
            SalesOrderConfirmationIdempotencyConflict,
          )

          const failingSales = yield* Effect.provide(
            makeSalesService,
            Layer.mergeAll(
              Layer.succeed(Database, database),
              Layer.succeed(AuthorizationService, authorization),
              Layer.succeed(MessagingService, {
                ...messaging,
                append: () =>
                  Effect.fail(
                    new DatabaseFailure({ operation: "messaging.test.append", cause: null }),
                  ),
              }),
            ),
          )

          assert.instanceOf(
            yield* Effect.flip(
              failingSales.confirmOrder({
                ...input,
                orderId: rollbackOrder.id,
                commandId: "sales-confirm-rollback-command",
                correlationId: "sales-confirm-rollback-correlation",
                idempotencyKey: "sales-confirm-rollback",
              }),
            ),
            DatabaseFailure,
          )

          const rollbackRows = yield* Effect.promise(
            () =>
              client<
                {
                  status: string
                  confirmed_at: Date | null
                  confirmation_idempotency_key: string | null
                  events: number
                }[]
              >`
              select o.status, o.confirmed_at, o.confirmation_idempotency_key,
                (select count(*)::integer from messaging.event_outbox e
                  where e.tenant_id = o.tenant_id
                    and e.aggregate_type = 'sales_order'
                    and e.aggregate_id = o.id
                    and e.event_type = 'sales.order.confirmed') as events
              from sales.orders o
              where o.tenant_id = ${tenant!.id} and o.id = ${rollbackOrder.id}
            `,
          )

          assert.strictEqual(rollbackRows[0]?.status, "draft")
          assert.isNull(rollbackRows[0]?.confirmed_at)
          assert.isNull(rollbackRows[0]?.confirmation_idempotency_key)
          assert.strictEqual(rollbackRows[0]?.events, 0)

          const retried = yield* sales.confirmOrder({
            ...input,
            orderId: rollbackOrder.id,
            commandId: "sales-confirm-retry-command",
            correlationId: "sales-confirm-retry-correlation",
            idempotencyKey: "sales-confirm-rollback",
          })

          assert.strictEqual(retried.status, "confirmed")

          const retryEvents = yield* Effect.promise(
            () =>
              client<{ count: number }[]>`
              select count(*)::integer as count
              from messaging.event_outbox
              where tenant_id = ${tenant!.id}
                and aggregate_type = 'sales_order'
                and aggregate_id = ${rollbackOrder.id}
                and event_type = 'sales.order.confirmed'
            `,
          )

          assert.strictEqual(retryEvents[0]?.count, 1)

          assert.instanceOf(
            yield* Effect.flip(
              sales.confirmOrder({
                principal,
                tenantId: tenant!.id,
                orderId: order.id,
                commandId: "sales-confirm-conflict-command",
                correlationId: "sales-confirm-conflict-correlation",
                causationId: null,
                idempotencyKey: "sales-confirm-2",
              }),
            ),
            SalesOrderConfirmationIdempotencyConflict,
          )
        }).pipe(Effect.provide(authorizationLayer))
      }),
    ),
)

// [SAL-ORDER-1]
it.effect.skipIf(databaseUrl === undefined)(
  "rejects orphaned order confirmation metadata in PostgreSQL",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const [tenant] = yield* Effect.promise(
          () =>
            client<{ id: string }[]>`
            insert into auth.tenants (slug) values (${uuidv7()}) returning id
          `,
        )

        const [customer] = yield* Effect.promise(
          () =>
            client<{ id: string }[]>`
            insert into sales.customers (tenant_id, name, email)
            values (${tenant!.id}, 'Metadata Customer', ${uuidv7()} || '@example.test')
            returning id
          `,
        )

        const draftKey = yield* postgresFailure(
          () =>
            client`
            insert into sales.orders
              (tenant_id, customer_id, status, confirmation_idempotency_key, total)
            values (${tenant!.id}, ${customer!.id}, 'draft', 'orphaned-key', 10)
          `,
        )

        const confirmedKey = yield* postgresFailure(
          () =>
            client`
            insert into sales.orders
              (tenant_id, customer_id, status, confirmed_at, total)
            values (${tenant!.id}, ${customer!.id}, 'confirmed', now(), 10)
          `,
        )

        for (const failure of [draftKey, confirmedKey]) {
          assert.strictEqual(postgresCode(failure), "23514")
          assert.strictEqual(postgresConstraint(failure), "orders_confirmation_metadata_check")
        }
      }),
    ),
)

// [SAL-CUST-1]
it.effect.skipIf(databaseUrl === undefined)(
  "rejects noncanonical customer email values in PostgreSQL",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const [tenant] = yield* Effect.promise(
          () =>
            client<{ id: string }[]>`
            insert into auth.tenants (slug) values (${uuidv7()}) returning id
          `,
        )

        for (const email of ["   ", "Alice@EXAMPLE.COM", " alice@example.com "]) {
          const failure = yield* postgresFailure(
            () =>
              client`
              insert into sales.customers (tenant_id, name, email)
              values (${tenant!.id}, 'Invalid Email Customer', ${email})
            `,
          )

          assert.strictEqual(postgresCode(failure), "23514")
          assert.strictEqual(postgresConstraint(failure), "customers_email_normalization_check")
        }
      }),
    ),
)

// [SAL-ORDER-3]
it.effect.skipIf(databaseUrl === undefined)(
  "rejects a cross-tenant customer reference through the PostgreSQL constraint",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const database = makePostgresDatabase(client)

        const [tenantA, tenantB] = yield* Effect.promise(
          () =>
            client<{ id: string }[]>`
            insert into auth.tenants (slug)
            values (${uuidv7()}), (${uuidv7()})
            returning id
          `,
        )

        const authorizationLayer = makeAuthorizationTestLayer(
          [tenantA!.id, tenantB!.id].flatMap((tenantId) =>
            capabilities.map((capability) => ({
              userAccountId: principal.userAccountId,
              tenantId,
              capability,
            })),
          ),
        )

        yield* Effect.gen(function* () {
          const authorization = yield* AuthorizationService

          const messaging = yield* makeMessagingService.pipe(
            Effect.provideService(Database, database),
          )

          const sales = yield* Effect.provide(
            makeSalesService,
            Layer.mergeAll(
              Layer.succeed(Database, database),
              Layer.succeed(AuthorizationService, authorization),
              Layer.succeed(MessagingService, messaging),
            ),
          )

          const customer = yield* sales.createCustomer({
            principal,
            tenantId: tenantA!.id,
            name: "Tenant A Customer",
            email: "tenant-a@example.test",
          })

          assert.instanceOf(
            yield* Effect.flip(
              sales.createOrder({
                currency: "IDR",
                principal,
                tenantId: tenantB!.id,
                customerId: customer.id,
                lines: [{ itemId: uuidv7(), quantity: "1", unitPrice: "10.00" }],
              }),
            ),
            CustomerNotFound,
          )
        }).pipe(Effect.provide(authorizationLayer))
      }),
    ),
)

// [SAL-ORDER-1]
it.effect.skipIf(databaseUrl === undefined)(
  "protects confirmed order snapshots and terminal totals in PostgreSQL",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const [tenant] = yield* Effect.promise(
          () =>
            client<{ id: string }[]>`
            insert into auth.tenants (slug) values (${uuidv7()}) returning id
          `,
        )

        const [customer] = yield* Effect.promise(
          () =>
            client<{ id: string }[]>`
            insert into sales.customers (tenant_id, name, email)
            values (${tenant!.id}, 'Snapshot Customer', ${uuidv7()} || '@example.test')
            returning id
          `,
        )

        const nonDraftInsert = yield* postgresFailure(
          () =>
            client`
            insert into sales.orders
              (tenant_id, customer_id, status, confirmation_idempotency_key, confirmed_at, total)
            values
              (${tenant!.id}, ${customer!.id}, 'confirmed', 'invalid-initial-state', now(), 0)
          `,
        )

        assert.strictEqual(postgresCode(nonDraftInsert), "23514")
        assert.strictEqual(postgresConstraint(nonDraftInsert), "sales_order_state_transition_check")

        const [order] = yield* Effect.promise(
          () =>
            client<{ id: string }[]>`
            insert into sales.orders (tenant_id, customer_id, total)
            values (${tenant!.id}, ${customer!.id}, 10.00)
            returning id
          `,
        )

        yield* Effect.promise(
          () =>
            client`
            insert into sales.order_lines (tenant_id, order_id, item_id, quantity, unit_price)
            values (${tenant!.id}, ${order!.id}, ${uuidv7()}, 1, 10.00)
          `,
        )

        const invalidTransition = yield* postgresFailure(
          () =>
            client`
            update sales.orders set status = 'cancelled' where id = ${order!.id}
          `,
        )

        assert.strictEqual(postgresCode(invalidTransition), "23514")
        assert.strictEqual(
          postgresConstraint(invalidTransition),
          "sales_order_state_transition_check",
        )
        yield* Effect.promise(
          () =>
            client`
            update sales.orders
            set status = 'confirmed', confirmation_idempotency_key = 'snapshot-confirmation',
              confirmed_at = now()
            where id = ${order!.id}
          `,
        )

        for (const mutation of [
          () =>
            client`update sales.order_lines set unit_price = 11.00 where order_id = ${order!.id}`,
          () =>
            client`insert into sales.order_lines
            (tenant_id, order_id, item_id, quantity, unit_price)
            values (${tenant!.id}, ${order!.id}, ${uuidv7()}, 1, 10.00)`,
          () => client`delete from sales.order_lines where order_id = ${order!.id}`,
          () => client`update sales.orders set total = 11.00 where id = ${order!.id}`,
        ]) {
          const failure = yield* postgresFailure(mutation)
          assert.strictEqual(postgresCode(failure), "23514")
        }

        const [badOrder] = yield* Effect.promise(
          () =>
            client<{ id: string }[]>`
            insert into sales.orders (tenant_id, customer_id, total)
            values (${tenant!.id}, ${customer!.id}, 11.00)
            returning id
          `,
        )

        yield* Effect.promise(
          () =>
            client`
            insert into sales.order_lines (tenant_id, order_id, item_id, quantity, unit_price)
            values (${tenant!.id}, ${badOrder!.id}, ${uuidv7()}, 1, 11.00)
          `,
        )

        const inconsistent = yield* postgresFailure(() =>
          client.begin(async (transaction) => {
            await transaction`
              update sales.order_lines
              set unit_price = 10.00
              where tenant_id = ${tenant!.id} and order_id = ${badOrder!.id}
            `
            await transaction`
              update sales.orders
              set status = 'confirmed', confirmation_idempotency_key = 'bad-total-confirmation',
                confirmed_at = now()
              where id = ${badOrder!.id}
            `
            await transaction`set constraints all immediate`
          }),
        )

        assert.strictEqual(postgresCode(inconsistent), "23514")
        assert.strictEqual(
          postgresConstraint(inconsistent),
          "sales_terminal_order_total_consistent",
        )
      }),
    ),
)
