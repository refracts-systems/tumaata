import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as TestClock from "effect/testing/TestClock"

import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import {
  BillingCapabilities,
  BillingOpeningService,
  InvoiceListService,
} from "../../erp/modules/billing/mod.ts"
import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import { ProcurementCapabilities, PurchaseLists } from "../../erp/modules/procurement/mod.ts"
import { SalesCapabilities, SalesLists } from "../../erp/modules/sales/mod.ts"
import {
  PaymentList,
  SettlementCapabilities,
  SettlementService,
} from "../../erp/modules/settlement/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import {
  type ListCondition,
  ListConditionRefused,
} from "../../framework/modules/list-filters/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture, seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { migrationSteps } from "../support/migration-steps.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const reader = { userAccountId: "ana", sessionId: "ana-session" }
const id = (suffix: number) => `018f5000-0000-7000-8000-${String(suffix).padStart(12, "0")}`

const capabilities = [
  AccountingCapabilities,
  BillingCapabilities,
  PartyCapabilities,
  ProcurementCapabilities,
  SalesCapabilities,
  SettlementCapabilities,
].flatMap((owner) => Object.values(owner))

const grantsIn = (tenantId: string) =>
  capabilities.map((capability) => ({
    userAccountId: reader.userAccountId,
    tenantId,
    capability,
  }))

const [cement, nails] = [id(1), id(2)]
const [andi, budi] = [id(11), id(12)]
const [semen, baja] = [id(21), id(22)]
const [main, spare] = [id(31), id(32)]
const [draft, confirmed, foreign] = [id(41), id(42), id(43)]
const [asked, sent] = [id(51), id(52)]
const [single, combined] = [id(61), id(62)]
const [ordered, waiting] = [id(71), id(72)]
const [arrived, older] = [id(81), id(82)]

/** Two customers, two suppliers, and their documents, as the services of their owners leave them. */
const documentsOf = (tenant: string, entity: string) => `
  update party.legal_entities set time_zone = 'Asia/Jakarta' where id = '${entity}';
  insert into product.products (id, tenant_id, code, name, type, unit_of_measure)
  values ('${cement}', '${tenant}', 'SEMEN', 'Semen', 'service', 'SAK'),
    ('${nails}', '${tenant}', 'PAKU', 'Paku', 'service', 'DUS');
  insert into inventory.warehouses (id, tenant_id, legal_entity_id, name)
  values ('${main}', '${tenant}', '${entity}', 'Utama'), ('${spare}', '${tenant}', '${entity}', 'Cadangan');
  insert into party.parties (id, tenant_id, kind, name)
  values ('${id(91)}', '${tenant}', 'organization', 'CV Andi'),
    ('${id(92)}', '${tenant}', 'organization', 'CV Budi'),
    ('${id(93)}', '${tenant}', 'organization', 'PT Semen'),
    ('${id(94)}', '${tenant}', 'organization', 'PT Baja');
  insert into party.party_roles (tenant_id, party_id, role)
  values ('${tenant}', '${id(91)}', 'customer'), ('${tenant}', '${id(92)}', 'customer'),
    ('${tenant}', '${id(93)}', 'supplier'), ('${tenant}', '${id(94)}', 'supplier');
  insert into party.party_relationships (id, tenant_id, party_id, legal_entity_id, kind)
  values ('${id(95)}', '${tenant}', '${id(91)}', '${entity}', 'customer'),
    ('${id(96)}', '${tenant}', '${id(92)}', '${entity}', 'customer'),
    ('${id(97)}', '${tenant}', '${id(93)}', '${entity}', 'supplier'),
    ('${id(98)}', '${tenant}', '${id(94)}', '${entity}', 'supplier');
  insert into sales.customers
    (id, tenant_id, name, email, party_id, party_relationship_id, legal_entity_id)
  values ('${andi}', '${tenant}', 'CV Andi', 'a@a.test', '${id(91)}', '${id(95)}', '${entity}'),
    ('${budi}', '${tenant}', 'CV Budi', 'b@a.test', '${id(92)}', '${id(96)}', '${entity}');
  insert into procurement.supplier_accounts (id, tenant_id, supplier_relationship_id, legal_entity_id)
  values ('${semen}', '${tenant}', '${id(97)}', '${entity}'),
    ('${baja}', '${tenant}', '${id(98)}', '${entity}');

  insert into sales.orders (id, tenant_id, customer_id, legal_entity_id, total, currency, created_at)
  values ('${draft}', '${tenant}', '${andi}', '${entity}', 250, null, '2026-12-29T17:30:00Z'),
    ('${confirmed}', '${tenant}', '${budi}', '${entity}', 1500, 'IDR', '2026-12-30T03:00:00.123456Z'),
    ('${foreign}', '${tenant}', '${budi}', '${entity}', 900, 'USD', '2026-12-30T03:00:00.123456Z');
  insert into sales.order_lines (id, tenant_id, order_id, item_id, quantity, unit_price, description)
  values ('${id(44)}', '${tenant}', '${draft}', '${cement}', 5, 10, null),
    ('${id(45)}', '${tenant}', '${draft}', '${nails}', 200, 1, 'Tahap 1'),
    ('${id(46)}', '${tenant}', '${confirmed}', '${cement}', 120, 10, null),
    ('${id(47)}', '${tenant}', '${confirmed}', '${nails}', 300, 1, null),
    ('${id(48)}', '${tenant}', '${foreign}', '${nails}', 9, 100, null);
  update sales.orders set status = 'confirmed', confirmation_idempotency_key = 'k', number = 'SO/2026/00007',
    confirmed_at = '2026-12-30T17:30:00Z', receivable_net_days = 0
  where id = '${confirmed}';
  insert into sales.quotations
    (id, tenant_id, customer_id, legal_entity_id, total, currency, valid_until, created_at)
  values ('${asked}', '${tenant}', '${andi}', '${entity}', 700, 'IDR', null, '2026-12-28T03:00:00Z'),
    ('${sent}', '${tenant}', '${budi}', '${entity}', 80, 'IDR', '2027-01-05', '2026-12-29T03:00:00Z');
  insert into sales.quotation_lines
    (tenant_id, quotation_id, product_id, quantity, list_price, unit_price)
  values ('${tenant}', '${asked}', '${cement}', 7, 100, 100), ('${tenant}', '${sent}', '${nails}', 80, 1, 1);
  insert into sales.deliveries
    (id, tenant_id, order_id, legal_entity_id, warehouse_id, number, delivery_date)
  values ('${single}', '${tenant}', '${confirmed}', '${entity}', '${main}', 'DO/1', '2026-12-30'),
    ('${combined}', '${tenant}', null, '${entity}', '${spare}', 'DO/2', '2026-12-31');
  insert into sales.delivery_lines (tenant_id, delivery_id, order_id, order_line_id, quantity)
  values ('${tenant}', '${single}', '${confirmed}', '${id(46)}', 100),
    ('${tenant}', '${combined}', '${confirmed}', '${id(46)}', 20),
    ('${tenant}', '${combined}', '${confirmed}', '${id(47)}', 150);

  insert into procurement.purchase_orders
    (id, tenant_id, supplier_account_id, legal_entity_id, total, currency, created_at)
  values ('${ordered}', '${tenant}', '${semen}', '${entity}', 400, 'IDR', '2026-12-20T03:00:00Z'),
    ('${waiting}', '${tenant}', '${baja}', '${entity}', 900, 'IDR', '2026-12-21T03:00:00Z');
  insert into procurement.purchase_order_lines
    (id, tenant_id, purchase_order_id, item_id, quantity, unit_price, position, unit_of_measure)
  values ('${id(73)}', '${tenant}', '${ordered}', '${cement}', 40, 10, 1, 'SAK'),
    ('${id(74)}', '${tenant}', '${waiting}', '${nails}', 90, 10, 1, 'DUS');`

/** The numbers in the ids, which are easier to read in an expectation. */
const names = (documents: ReadonlyArray<{ readonly id: string }>) =>
  documents.map((document) => Number(document.id.slice(-12)))

// [SAL-LIST-1] [PRC-LIST-1] ADR-0288
it.effect.skipIf(databaseUrl === undefined)(
  "lists the documents of sales and procurement by page, by field, and by line",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        // ---- A receipt from before gets the legal entity of its orders.
        const { run, before, fromHere } = migrationSteps(client, "document_lists")
        yield* before
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const { legalEntityId: elsewhere } = yield* Effect.promise(() =>
          seedLegalEntity(client, tenantId, "PT Lain"),
        )

        yield* run(documentsOf(tenantId, legalEntityId))
        // Written without the checks of a confirmation, which this test does not make.
        yield* run(`
          set local session_replication_role = replica;
          update procurement.purchase_orders set status = 'confirmed', confirmation_idempotency_key = 'k',
            confirmed_at = '2026-12-22T03:00:00Z' where id = '${ordered}';
          insert into procurement.purchase_receipts
            (id, tenant_id, purchase_order_id, warehouse_id, idempotency_key, number, received_at, received_on)
          values
            ('${arrived}', '${tenantId}', null, '${main}', 'a', 'GR/2', '2026-12-28T03:00:00Z', '2026-12-28'),
            ('${older}', '${tenantId}', '${ordered}', '${spare}', 'b', null, '2026-12-24T03:00:00Z', null);
          insert into procurement.purchase_receipt_lines (tenant_id, receipt_id, purchase_order_id,
            purchase_order_line_id, item_id, quantity, unit_of_measure)
          values
            ('${tenantId}', '${arrived}', '${ordered}', '${id(73)}', '${cement}', 15, 'SAK'),
            ('${tenantId}', '${older}', '${ordered}', '${id(73)}', '${cement}', 4, 'SAK')`)
        yield* fromHere

        // Receipts stay as they were recorded after it.
        assert.isTrue(
          yield* run(`update procurement.purchase_receipts set number = 'x'`).pipe(
            Effect.sandbox,
            Effect.match({ onSuccess: () => false, onFailure: () => true }),
          ),
        )

        yield* Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse("2026-12-31T03:00:00Z"))
          const sales = yield* SalesLists
          const purchases = yield* PurchaseLists
          const scope = { principal: reader, tenantId, legalEntityId }

          const having = (...conditions: ReadonlyArray<ListCondition>) => ({ ...scope, conditions })

          const oneOf = (field: string, ...values: ReadonlyArray<string>) =>
            ({ field, operator: "one_of", values }) as const

          const orders = (...conditions: ReadonlyArray<ListCondition>) =>
            sales.orders
              .list(having(...conditions))
              .pipe(Effect.map(({ documents }) => names(documents)))

          // ---- Two orders of the same moment stay apart on two pages, and the last page says so.
          const first = yield* sales.orders.list({ ...scope, limit: 1 })
          assert.deepStrictEqual(names(first.documents), [43])
          assert.strictEqual(first.next, `2026-12-30T03:00:00.123456Z_${foreign}`)
          const second = yield* sales.orders.list({ ...scope, limit: 1, after: first.next! })
          assert.deepStrictEqual(names(second.documents), [42])
          const third = yield* sales.orders.list({ ...scope, limit: 1, after: second.next! })
          assert.deepStrictEqual([names(third.documents), third.next], [[41], null])
          assert.deepStrictEqual(second.documents[0], {
            id: confirmed,
            number: "SO/2026/00007",
            customerId: budi,
            customerName: "CV Budi",
            status: "confirmed",
            total: "1500.00",
            currency: "IDR",
            createdAt: "2026-12-30T03:00:00.123Z",
            confirmedAt: "2026-12-30T17:30:00.000Z",
            matched: null,
          })
          assert.strictEqual(
            (yield* Effect.flip(
              sales.orders.list({ ...scope, after: `2026-02-31T03:00:00.000000Z_${draft}` }),
            ))._tag,
            "SchemaError",
          )

          // ---- A day is the one of the legal entity: half past midnight in Jakarta is still the day before in UTC.
          assert.deepStrictEqual(
            yield* orders({ field: "created", operator: "before", value: "2026-12-30" }),
            [],
          )
          assert.deepStrictEqual(
            yield* orders({
              field: "created",
              operator: "between",
              from: "2026-12-30",
              to: "2026-12-30",
            }),
            [43, 42, 41],
          )
          assert.deepStrictEqual(
            yield* orders({ field: "confirmed", operator: "after", value: "2026-12-30" }),
            [42],
          )
          assert.deepStrictEqual(yield* orders({ field: "confirmed", operator: "past" }), [])
          assert.deepStrictEqual(
            yield* orders({ field: "confirmed", operator: "next_days", days: 0 }),
            [42],
          )
          assert.deepStrictEqual(yield* orders({ field: "confirmed", operator: "empty" }), [43, 41])

          // ---- Fields, and amounts in one currency only.
          assert.deepStrictEqual(
            yield* orders(oneOf("status", "draft"), oneOf("customer", budi)),
            [43],
          )
          assert.deepStrictEqual(
            yield* orders({ field: "total", operator: "above", value: "50.00", currency: "IDR" }),
            [42, 41],
          )

          // ---- One and the same line has both, and the list names it.
          const large = yield* sales.orders.list(
            having(oneOf("line.product", cement), {
              field: "line.quantity",
              operator: "above",
              value: "100",
            }),
          )

          assert.deepStrictEqual(names(large.documents), [42])
          assert.deepStrictEqual(large.documents[0]!.matched, {
            lineId: id(46),
            productId: cement,
            description: null,
            quantity: "120",
            unitPrice: "10.00",
            accountId: null,
            debit: null,
            credit: null,
            others: 0,
          })

          // ---- The words of the search box, and the counts.
          const searched = yield* sales.orders.list({ ...scope, search: "00007" })
          assert.deepStrictEqual(names(searched.documents), [42])
          assert.deepStrictEqual(yield* sales.orders.count(scope), { count: 3, more: false })
          assert.deepStrictEqual(
            yield* sales.orders.countValues({ ...scope, field: "status" }),
            [
              ["draft", 2],
              ["confirmed", 1],
              ["cancelled", 0],
            ].map(([value, count]) => ({
              value: String(value),
              count: Number(count),
              more: false,
            })),
          )
          assert.deepStrictEqual(yield* sales.orders.countValues({ ...scope, field: "customer" }), [
            { value: budi, count: 2, more: false },
            { value: andi, count: 1, more: false },
          ])

          // ---- What the list does not have is refused with what it has.
          const refused = yield* Effect.flip(sales.orders.list(having(oneOf("custom.a", "x"))))
          assert.instanceOf(refused, ListConditionRefused)
          assert.deepStrictEqual(refused.allowed, [
            "customer",
            "status",
            "created",
            "confirmed",
            "total",
            "line.product",
            "line.quantity",
            "line.unit_price",
          ])

          // ---- Quotations.
          const quotations = (...conditions: ReadonlyArray<ListCondition>) =>
            sales.quotations
              .list(having(...conditions))
              .pipe(Effect.map(({ documents }) => names(documents)))

          assert.deepStrictEqual(yield* quotations(), [52, 51])
          assert.deepStrictEqual(
            yield* quotations({ field: "valid_until", operator: "next_days", days: 7 }),
            [52],
          )
          assert.deepStrictEqual(yield* quotations(oneOf("line.product", cement)), [51])

          // ---- Deliveries: one can carry goods of several orders, so the customer comes from its lines.
          const deliveries = (...conditions: ReadonlyArray<ListCondition>) =>
            sales.deliveries
              .list(having(...conditions))
              .pipe(
                Effect.map(({ documents }) =>
                  documents.map(({ number, customerName, matched }) => [
                    number,
                    customerName,
                    matched?.quantity,
                  ]),
                ),
              )

          assert.deepStrictEqual(yield* deliveries(oneOf("customer", budi)), [
            ["DO/2", "CV Budi", undefined],
            ["DO/1", "CV Budi", undefined],
          ])
          assert.deepStrictEqual(yield* deliveries(oneOf("customer", andi)), [])
          assert.deepStrictEqual(
            yield* deliveries({ field: "customer", operator: "none_of", values: [budi] }),
            [],
          )
          assert.deepStrictEqual(yield* deliveries(oneOf("line.product", nails)), [
            ["DO/2", "CV Budi", "150"],
          ])

          // ---- Purchase orders and receipts.
          const bought = yield* purchases.orders.list(having(oneOf("status", "confirmed")))
          assert.deepStrictEqual(names(bought.documents), [71])

          const received = yield* purchases.receipts.list(having(oneOf("supplier", semen)))
          assert.deepStrictEqual(names(received.documents), [81, 82])
          assert.deepStrictEqual(
            received.documents.map(({ supplierAccountId }) => supplierAccountId),
            [semen, semen],
          )

          const undated = yield* purchases.receipts.list(
            having({ field: "received_on", operator: "empty" }, oneOf("warehouse", spare)),
          )

          assert.deepStrictEqual(names(undated.documents), [82])

          // ---- Another legal entity has none of it.
          const other = { ...scope, legalEntityId: elsewhere }

          const counts = yield* Effect.forEach(
            [
              sales.orders,
              sales.quotations,
              sales.deliveries,
              purchases.orders,
              purchases.receipts,
            ],
            (list) => list.count(other),
          )

          assert.deepStrictEqual(
            counts.map(({ count }) => count),
            [0, 0, 0, 0, 0],
          )
        }).pipe(Effect.provide(erpChainLayers(client, grantsIn(tenantId))))
      }),
    ),
  { timeout: 120_000 },
)

// [BIL-LIST-5] [SET-LIST-1] ADR-0288
it.effect.skipIf(databaseUrl === undefined)(
  "lists customer invoices and payments by what is still open",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        yield* Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse("2026-12-31T03:00:00Z"))
          const ledger = yield* GeneralLedgerService
          const opening = yield* BillingOpeningService
          const party = yield* PartyService
          const settlement = yield* SettlementService
          const invoices = yield* InvoiceListService
          const payments = yield* PaymentList
          const scope = { principal: reader, tenantId }
          const legal = { ...scope, legalEntityId }

          yield* ledger.applyChartTemplate({ ...legal, template: "neutral_trading" })
          const buyer = yield* party.create({ ...scope, kind: "organization", name: "PT Pembeli" })

          const invoice = (number: string, openAmount: string, dueDate: string) =>
            opening.loadItem({
              ...legal,
              invoiceId: uuidv7(),
              kind: "customer_invoice",
              partyId: buyer.id,
              number,
              invoiceDate: "2026-11-01",
              dueDate,
              currency: "IDR",
              openAmount,
              openedOn: "2026-11-30",
            })

          const late = yield* invoice("INV-1", "300", "2026-12-01")
          const later = yield* invoice("INV-2", "500", "2027-01-15")

          yield* opening.loadItem({
            ...legal,
            invoiceId: uuidv7(),
            kind: "supplier_bill",
            partyId: buyer.id,
            number: "TAG-1",
            invoiceDate: "2026-11-01",
            dueDate: "2026-12-01",
            currency: "IDR",
            openAmount: "50",
            openedOn: "2026-11-30",
          })

          const receive = (paymentDate: string, amount: string, invoiceId: string, used: string) =>
            settlement.receivePayment({
              ...legal,
              partyId: buyer.id,
              paymentDate,
              amount,
              allocations: [{ invoiceId, amount: used }],
            })

          const full = yield* receive("2026-12-10", "500.00", later.id, "500.00")
          const rest = yield* receive("2026-12-11", "200.00", late.id, "100.00")

          const all = yield* invoices.list(legal)
          assert.deepStrictEqual(
            all.documents.map(({ id: invoiceId }) => invoiceId).toSorted(),
            [late.id, later.id].toSorted(),
          )

          const overdue = yield* invoices.list({
            ...legal,
            conditions: [
              { field: "payment", operator: "one_of", values: ["open"] },
              { field: "due_date", operator: "past" },
            ],
          })

          assert.deepInclude(overdue.documents[0], {
            id: late.id,
            number: "INV-1",
            partyId: buyer.id,
            dueDate: "2026-12-01",
            openAmount: "200.00",
          })
          assert.lengthOf(overdue.documents, 1)

          const paid = yield* payments.list({ ...legal, limit: 1 })
          assert.deepStrictEqual(
            paid.documents.map((payment) => payment.id),
            [rest.id],
          )
          const next = yield* payments.list({ ...legal, limit: 1, after: paid.next! })
          assert.deepStrictEqual([next.documents[0]?.id, next.next], [full.id, null])

          const unused = yield* payments.list({
            ...legal,
            conditions: [{ field: "allocation", operator: "one_of", values: ["rest"] }],
          })

          assert.deepInclude(unused.documents[0], { id: rest.id, unallocatedAmount: "100.00" })
          assert.lengthOf(unused.documents, 1)
          assert.deepStrictEqual(yield* payments.countValues({ ...legal, field: "direction" }), [
            { value: "incoming", count: 2, more: false },
            { value: "outgoing", count: 0, more: false },
          ])
          // A payment has no lines to ask about.
          assert.notInclude(
            (yield* payments.fields(legal)).map(({ group }) => group),
            "content",
          )
        }).pipe(Effect.provide(erpChainLayers(client, grantsIn(tenantId))))
      }),
    ),
  { timeout: 120_000 },
)
