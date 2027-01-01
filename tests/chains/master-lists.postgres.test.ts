import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as TestClock from "effect/testing/TestClock"

import { AccountingCapabilities, JournalList } from "../../erp/modules/accounting/mod.ts"
import { BillingCapabilities, CreditNoteLists } from "../../erp/modules/billing/mod.ts"
import { DocumentSearch } from "../../erp/modules/documents/mod.ts"
import { InventoryCapabilities, StockLists } from "../../erp/modules/inventory/mod.ts"
import { PartyCapabilities, SupplierList } from "../../erp/modules/party/mod.ts"
import {
  ProcurementCapabilities,
  ProcurementService,
  PurchaseLists,
} from "../../erp/modules/procurement/mod.ts"
import { ProductCapabilities, ProductList } from "../../erp/modules/product/mod.ts"
import { SalesCapabilities, SalesLists } from "../../erp/modules/sales/mod.ts"
import { AuthorizationDenied } from "../../framework/modules/authorization/mod.ts"
import { ListConditionRefused } from "../../framework/modules/list-filters/mod.ts"
import { ListNotFound, ListViewService } from "../../framework/modules/list-views/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { grantsFor, seedErpFixture, seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const id = (suffix: number) => `018f5000-0000-7000-8000-${String(suffix).padStart(12, "0")}`

const names = (rows: ReadonlyArray<{ readonly id: string }>) =>
  rows.map((row) => Number(row.id.slice(-12)))

const [andi, budi, citra, dewi] = [id(11), id(12), id(13), id(14)]
const [semen, baja] = [id(21), id(22)]
const [cement, nails, advice] = [id(1), id(2), id(3)]
const [main, spare, abroad] = [id(31), id(32), id(33)]
const [sale, reversal, manual] = [id(41), id(42), id(43)]
const [cash, income] = [id(51), id(52)]
const [ours, theirs] = [id(61), id(62)]
const [back, toSupplier] = [id(71), id(72)]

/** The rows that the owners would leave, without the steps before them. */
const rowsOf = (tenant: string, entity: string, elsewhere: string) => `
  set local session_replication_role = replica;
  update party.legal_entities set time_zone = 'Asia/Jakarta';
  insert into product.products (id, tenant_id, code, name, type, category, unit_of_measure, active)
  values ('${cement}', '${tenant}', 'SEMEN', 'Semen', 'stockable', 'Bahan', 'SAK', true),
    ('${nails}', '${tenant}', 'PAKU', 'paku', 'stockable', 'Bahan', 'DUS', true),
    ('${advice}', '${tenant}', 'JASA', 'Konsultasi', 'service', null, 'JAM', false);
  insert into party.parties (id, tenant_id, kind, name)
  values ('${id(111)}', '${tenant}', 'organization', 'Andi'), ('${id(112)}', '${tenant}', 'organization', 'Budi'),
    ('${id(114)}', '${tenant}', 'organization', 'Dewi'), ('${id(121)}', '${tenant}', 'organization', 'PT Semen'),
    ('${id(122)}', '${tenant}', 'organization', 'PT Baja');
  insert into party.party_relationships (id, tenant_id, party_id, legal_entity_id, kind, active)
  values ('${semen}', '${tenant}', '${id(121)}', '${entity}', 'supplier', true),
    ('${id(23)}', '${tenant}', '${id(121)}', '${entity}', 'customer', true),
    ('${baja}', '${tenant}', '${id(122)}', '${entity}', 'supplier', false),
    ('${id(24)}', '${tenant}', '${id(122)}', '${elsewhere}', 'supplier', true);
  insert into procurement.supplier_accounts (id, tenant_id, supplier_relationship_id, legal_entity_id)
  values ('${id(25)}', '${tenant}', '${semen}', '${entity}');
  insert into sales.customers (id, tenant_id, name, email, party_id, party_relationship_id, legal_entity_id)
  values ('${andi}', '${tenant}', 'Toko Makmur', 'a@a.test', '${id(111)}', '${id(15)}', '${entity}'),
    ('${budi}', '${tenant}', 'Toko Makmur', 'b@a.test', '${id(112)}', '${id(16)}', '${entity}'),
    ('${citra}', '${tenant}', 'Ägir_100%', 'c@a.test', '${id(113)}', '${id(17)}', '${entity}'),
    ('${dewi}', '${tenant}', 'Dewi', 'd@a.test', '${id(114)}', '${id(18)}', '${elsewhere}');
  insert into billing.invoices (id, tenant_id, legal_entity_id, kind, party_id, number, supplier_reference,
    credited_invoice_id, invoice_date, due_date, subtotal, tax_total, total, open_amount, opened_on, journal_entry_id)
  select row.id::uuid, '${tenant}', '${entity}', row.kind::billing.invoice_kind, row.party::uuid, row.number,
    row.reference, row.credited::uuid, '2026-12-01', row.due::date, row.total, 0, row.total, row.open, case when row.due is null then null::date else '2026-12-01' end, '${sale}'
  from (values
    ('${id(81)}', 'customer_invoice', '${id(111)}', 'INV/1', null, null, '2026-12-10', 300, 200),
    ('${id(82)}', 'customer_invoice', '${id(111)}', 'INV/2', null, null, '2027-01-10', 50, 50),
    ('${id(83)}', 'customer_invoice', '${id(112)}', 'INV/3', null, null, '2027-01-10', 70, 70),
    ('${id(84)}', 'supplier_bill', '${id(121)}', 'BILL/1', 'S-1', null, '2026-12-31', 900, 900),
    ('${ours}', 'customer_credit_note', '${id(111)}', 'CN/1', null, '${id(81)}', null, 40, 0),
    ('${theirs}', 'supplier_credit_note', '${id(121)}', 'SCN/1', 'NOTA-908', '${id(84)}', null, 60, 60)
  ) as row (id, kind, party, number, reference, credited, due, total, open);
  insert into accounting.journal_entries (id, tenant_id, legal_entity_id, reference, number, posting_date,
    description, source_type, source_id, reverses_entry_id, status, posted_at)
  select row.id::uuid, '${tenant}', row.entity::uuid, row.id, row.number, row.day::date, row.text, row.source,
    row.document::uuid, row.reverses::uuid, row.status::accounting.journal_status, now()
  from (values
    ('${sale}', '${entity}', 'JV/1', '2026-12-01', 'Penjualan', 'billing.invoice', '${id(81)}', null, 'posted'),
    ('${reversal}', '${entity}', 'JV/2', '2026-12-02', 'Pembatalan', null, null, '${sale}', 'reversed'),
    ('${manual}', '${entity}', 'JV/3', '2026-12-02', 'Setoran awal', null, null, null, 'posted'),
    ('${id(44)}', '${elsewhere}', 'JV/1', '2026-12-03', 'Penjualan', null, null, null, 'posted')
  ) as row (id, entity, number, day, text, source, document, reverses, status);
  insert into accounting.journal_lines (id, tenant_id, entry_id, account_id, debit, credit)
  values ('${id(45)}', '${tenant}', '${sale}', '${cash}', 300, 0), ('${id(46)}', '${tenant}', '${sale}', '${income}', 0, 300),
    ('${id(47)}', '${tenant}', '${manual}', '${cash}', 80, 0), ('${id(48)}', '${tenant}', '${manual}', '${income}', 0, 80);
  insert into inventory.warehouses (id, tenant_id, legal_entity_id, name)
  values ('${main}', '${tenant}', '${entity}', 'Utama'), ('${spare}', '${tenant}', '${entity}', 'Cadangan'),
    ('${abroad}', '${tenant}', '${elsewhere}', 'Lain');
  insert into inventory.items (id, tenant_id, sku, name, unit_of_measure)
  values ('${cement}', '${tenant}', 'SEMEN', 'Semen', 'SAK'), ('${nails}', '${tenant}', 'PAKU', 'Paku', 'DUS'),
    ('${id(4)}', '${tenant}', 'PASIR', 'Pasir', 'M3');
  insert into inventory.stock_balances (tenant_id, warehouse_id, item_id, on_hand, reserved, inspection, blocked)
  values ('${tenant}', '${main}', '${cement}', 50, 10, 5, 0), ('${tenant}', '${spare}', '${cement}', 3, 0, 0, 3),
    ('${tenant}', '${abroad}', '${cement}', 900, 0, 0, 0), ('${tenant}', '${main}', '${nails}', 0, 0, 0, 0),
    ('${tenant}', '${abroad}', '${id(4)}', 8, 0, 0, 0);
  insert into inventory.movements (id, tenant_id, warehouse_id, item_id, quantity, kind, created_at)
  values ('${id(35)}', '${tenant}', '${main}', '${cement}', 60, 'receipt', '2026-12-30T17:30:00Z'),
    ('${id(36)}', '${tenant}', '${main}', '${cement}', -10, 'issue', '2026-12-31T01:00:00Z'),
    ('${id(37)}', '${tenant}', '${abroad}', '${cement}', 900, 'receipt', '2026-12-31T02:00:00Z');
  insert into sales.orders (id, tenant_id, customer_id, legal_entity_id, total, currency)
  values ('${id(73)}', '${tenant}', '${andi}', '${entity}', 300, 'IDR');
  insert into sales.order_lines (id, tenant_id, order_id, item_id, quantity, unit_price)
  values ('${id(74)}', '${tenant}', '${id(73)}', '${cement}', 30, 10);
  insert into sales.customer_returns
    (id, tenant_id, order_id, delivery_id, legal_entity_id, number, origin, requested_on, reason, requested_by)
  values ('${back}', '${tenant}', '${id(73)}', '${id(75)}', '${entity}', 'RET/1', 'customer', '2026-12-20', 'Pecah', 'ana');
  insert into sales.customer_return_lines
    (tenant_id, return_id, delivery_id, order_line_id, quantity, goods_back, resolution)
  values ('${tenant}', '${back}', '${id(75)}', '${id(74)}', 4, true, 'credit');
  insert into procurement.purchase_orders
    (id, tenant_id, supplier_account_id, legal_entity_id, total, currency)
  values ('${id(76)}', '${tenant}', '${id(25)}', null, 400, 'IDR');
  insert into procurement.purchase_returns
    (id, tenant_id, purchase_order_id, warehouse_id, number, return_date)
  values ('${toSupplier}', '${tenant}', '${id(76)}', '${main}', 'PR/1', '2026-12-21');`

const everything = [
  AccountingCapabilities,
  BillingCapabilities,
  InventoryCapabilities,
  PartyCapabilities,
  ProcurementCapabilities,
  ProductCapabilities,
  SalesCapabilities,
].flatMap((owner) => Object.values(owner))

const oneOf = (field: string, ...values: ReadonlyArray<string>) =>
  ({ field, operator: "one_of", values }) as const

const none = (field: string) => ({ field, operator: "empty" }) as const

// [SAL-LIST-2] [SAL-LIST-3] [PRC-LIST-2] [BIL-LIST-6] [BIL-LIST-7] [ACC-LIST-1] [INV-LIST-1] [INV-LIST-2] [PRD-LIST-1] [SAL-LIST-4] [PRC-LIST-3] ADR-0299 ADR-0300
it.effect.skipIf(databaseUrl === undefined)(
  "lists customers, suppliers, products, journals, credit notes, returns, and stock",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const { legalEntityId: elsewhere } = yield* Effect.promise(() =>
          seedLegalEntity(client, tenantId, "PT Lain"),
        )

        yield* Effect.promise(() =>
          client.begin((tx) => tx.unsafe(rowsOf(tenantId, legalEntityId, elsewhere))),
        )

        const grants = [
          ...grantsFor("ana", tenantId, everything),
          ...grantsFor("sam", tenantId, [
            SalesCapabilities.customerRead,
            PartyCapabilities.partyRelationshipRead,
          ]),
        ]

        yield* Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse("2026-12-31T03:00:00Z"))
          const { customers, returns } = yield* SalesLists
          const suppliers = yield* SupplierList
          const products = yield* ProductList
          const journals = yield* JournalList
          const creditNotes = yield* CreditNoteLists
          const purchases = yield* PurchaseLists
          const procurement = yield* ProcurementService
          const { stock, movements } = yield* StockLists

          const as = (userAccountId: string) => ({
            principal: { userAccountId, sessionId: "lists" },
            tenantId,
            legalEntityId,
          })

          const ana = as("ana")
          const sam = as("sam")

          // ---- Customers by name, page by page; two of one name stay apart.
          const seen: Array<number> = []
          const one = { ...ana, limit: 1 }
          let page = yield* customers.list(one)
          let after = page.next
          seen.push(...names(page.documents))

          while (page.next !== null) {
            after = page.next
            page = yield* customers.list({ ...one, after })
            seen.push(...names(page.documents))
          }

          assert.sameMembers(seen, [11, 12, 13])
          assert.deepStrictEqual(
            seen.filter((n) => n !== 13),
            [11, 12],
          )
          assert.strictEqual((yield* customers.count(ana)).count, 3)

          // A page of one list does not continue another one.
          assert.instanceOf(
            yield* Effect.flip(journals.list({ ...ana, after: after! })),
            ListConditionRefused,
          )

          // ---- What they owe comes from Billing, and only for who may read its documents.
          const owe = (yield* customers.list(ana)).documents

          assert.deepStrictEqual(
            owe
              .toSorted((a, b) => a.id.localeCompare(b.id))
              .map(({ balance }) => [balance?.open, balance?.overdue]),
            [
              ["250.00", "200.00"],
              ["70.00", "0.00"],
              ["0.00", "0.00"],
            ],
          )

          const customersWith = (condition: ReturnType<typeof oneOf> | ReturnType<typeof none>) =>
            customers
              .list({ ...ana, conditions: [condition] })
              .pipe(Effect.map(({ documents }) => names(documents)))

          assert.deepStrictEqual(yield* customersWith(oneOf("balance", "overdue")), [11])
          assert.deepStrictEqual(yield* customersWith(oneOf("balance", "open")), [11, 12])
          assert.deepStrictEqual(yield* customersWith(none("balance")), [13])

          assert.isTrue(
            (yield* customers.list(sam)).documents.every(({ balance }) => balance === null),
          )
          assert.notInclude(
            (yield* customers.fields(sam)).map(({ key }) => key),
            "balance",
          )
          assert.instanceOf(
            yield* Effect.flip(
              customers.list({ ...sam, conditions: [oneOf("balance", "overdue")] }),
            ),
            ListConditionRefused,
          )

          // ---- Suppliers, also those who never got an order.
          const all = (yield* suppliers.list(ana)).documents
          assert.deepStrictEqual(names(all), [22, 21])
          assert.deepInclude(all[1], {
            name: "PT Semen",
            active: true,
            customerToo: true,
            balance: { open: "900.00", overdue: "0.00" },
          })
          assert.deepStrictEqual(
            names((yield* suppliers.list({ ...ana, search: "sem" })).documents),
            [21],
          )
          assert.deepStrictEqual(
            names(
              (yield* suppliers.list({ ...ana, conditions: [oneOf("status", "inactive")] }))
                .documents,
            ),
            [22],
          )

          const accountsOf = (relationshipId: string) =>
            procurement
              .listSupplierAccounts({ ...ana, relationshipId })
              .pipe(Effect.map((accounts) => names(accounts)))

          assert.deepStrictEqual(yield* accountsOf(semen), [25])
          assert.deepStrictEqual(yield* accountsOf(baja), [])

          // ---- Products of the whole company, by a category that is a free text.
          assert.sameMembers(names((yield* products.list(ana)).documents), [1, 2, 3])
          assert.sameMembers(
            names(
              (yield* products.list({ ...ana, conditions: [oneOf("category", "Bahan")] }))
                .documents,
            ),
            [1, 2],
          )
          assert.deepStrictEqual(yield* products.countValues({ ...ana, field: "category" }), [
            { value: "Bahan", count: 2, more: false },
          ])

          // ---- Journals by date, by where they come from, and by what an account got.
          const written = (yield* journals.list(ana)).documents
          assert.deepStrictEqual(names(written), [43, 42, 41])
          assert.deepInclude(written[2], { number: "JV/1", total: "300.00" })

          const journalsWith = (...conditions: ReadonlyArray<ReturnType<typeof oneOf>>) =>
            journals.list({ ...ana, conditions })

          assert.deepStrictEqual(
            names((yield* journalsWith(oneOf("kind", "reversal"))).documents),
            [42],
          )
          assert.deepStrictEqual(
            names((yield* journalsWith(oneOf("source", "billing.invoice"))).documents),
            [41],
          )

          const debited = yield* journals.list({
            ...ana,
            conditions: [
              oneOf("line.account", cash),
              { field: "line.debit", operator: "above", value: "100", currency: "IDR" },
            ],
          })

          assert.deepStrictEqual(names(debited.documents), [41])
          assert.deepInclude(debited.documents[0]?.matched, {
            accountId: cash,
            debit: "300.00",
            quantity: null,
          })

          // ---- Credit notes of customers and of suppliers are two lists.
          assert.deepStrictEqual(names((yield* creditNotes.customer.list(ana)).documents), [61])

          const received = (yield* creditNotes.supplier.list({ ...ana, search: "NOTA-908" }))
            .documents

          assert.deepStrictEqual(names(received), [62])
          assert.deepInclude(received[0], { openAmount: "60.00", creditedInvoiceId: id(84) })
          assert.lengthOf(
            (yield* creditNotes.customer.list({ ...ana, conditions: [oneOf("use", "rest")] }))
              .documents,
            0,
          )

          // ---- Returns by customer and by product; an old order has the entity of its supplier.
          const returned = yield* returns.list({
            ...ana,
            conditions: [oneOf("customer", andi), oneOf("line.product", cement)],
          })

          assert.deepInclude(returned.documents[0], {
            id: back,
            customerName: "Toko Makmur",
            status: "requested",
          })
          assert.strictEqual(returned.documents[0]?.matched?.quantity, "4")
          assert.deepStrictEqual(names((yield* purchases.returns.list(ana)).documents), [72])
          assert.lengthOf(
            (yield* purchases.returns.list({ ...ana, legalEntityId: elsewhere })).documents,
            0,
          )

          // ---- Stock of this legal entity: one row per item, and what ran out is still there.
          const kept = (yield* stock.list(ana)).documents
          assert.deepStrictEqual(names(kept), [2, 1])
          assert.deepInclude(kept[1], {
            onHand: "53",
            reserved: "10",
            held: "8",
            free: "35",
            warehouses: 2,
          })

          const stockWith = (
            ...conditions: ReadonlyArray<ReturnType<typeof oneOf | typeof none>>
          ) =>
            stock.list({ ...ana, conditions }).pipe(Effect.map(({ documents }) => names(documents)))

          assert.deepStrictEqual(yield* stockWith(oneOf("stock", "held")), [1])
          assert.deepStrictEqual(yield* stockWith(none("stock")), [2])
          assert.deepStrictEqual(yield* stockWith(oneOf("warehouse", spare)), [1])

          const moved = (yield* movements.list(ana)).documents
          assert.deepStrictEqual(names(moved), [36, 35])
          assert.deepInclude(moved[0], { quantity: "-10", itemName: "Semen", kind: "issue" })
          // Half past midnight in Jakarta is the last day of the year.
          assert.strictEqual(
            (yield* movements.count({
              ...ana,
              conditions: [{ field: "moved", operator: "before", value: "2026-12-31" }],
            })).count,
            0,
          )

          // ---- One search over every list, by name and by number.
          const everywhere = yield* DocumentSearch

          const finding = (reader: typeof ana, text: string) =>
            Effect.map(everywhere.search({ ...reader, text }), ({ found, exact }) => ({
              found: found.map(({ list, results }) => [list, ...names(results)]),
              exact: names(exact),
            }))

          assert.deepStrictEqual(yield* finding(ana, "semen"), {
            found: [
              ["party.supplier", 21],
              ["product.product", 1],
            ],
            exact: [],
          })
          assert.deepStrictEqual(yield* finding(sam, "sem"), {
            found: [["party.supplier", 21]],
            exact: [],
          })

          const [credited] = (yield* everywhere.search({ ...ana, text: "NOTA-908" })).found
          assert.deepStrictEqual(credited, {
            list: "billing.supplier_credit_note",
            more: false,
            results: [
              {
                id: theirs,
                number: "SCN/1",
                name: null,
                partyName: "PT Semen",
                state: "open",
                amount: "60.00",
                currency: "IDR",
                date: "2026-12-01",
              },
            ],
          })

          const [goods] = (yield* everywhere.search({ ...ana, text: "ret/1" })).found
          assert.deepInclude(goods?.results[0], { partyName: "Toko Makmur", state: "requested" })
          // Too short for words, and still found as the whole number.
          assert.deepStrictEqual(yield* finding(ana, "CN/1"), { found: [], exact: [61] })
          assert.instanceOf(
            yield* Effect.flip(everywhere.search({ ...as("nobody"), text: "semen" })),
            AuthorizationDenied,
          )

          // ---- Views: every list has them, and every one of Tumaata works.
          const service = yield* ListViewService

          const lists = {
            "accounting.journal": journals,
            "billing.customer_credit_note": creditNotes.customer,
            "inventory.stock": stock,
            "inventory.movement": movements,
            "party.supplier": suppliers,
            "procurement.return": purchases.returns,
            "product.product": products,
            "sales.customer": customers,
            "sales.customer_return": returns,
          }

          for (const [name, list] of Object.entries(lists)) {
            const { views } = yield* (yield* service.of(name)).list(ana)

            for (const { id: view, conditions, problems } of views) {
              assert.deepStrictEqual(problems, [], `${name} ${view}`)
              yield* list.count({ ...ana, conditions })
            }
          }

          assert.instanceOf(yield* Effect.flip(service.of("sales.nothing")), ListNotFound)

          // A view on a field that this reader does not have says so instead of showing every row.
          const ofCustomers = yield* service.of("sales.customer")
          assert.isTrue(
            (yield* ofCustomers.list(sam)).views.every(({ problems }) => problems.length === 1),
          )

          // ---- One person's own columns, next to and apart from the pinned views.
          const chosen = () =>
            Effect.map(ofCustomers.list(sam), ({ pinned, columns }) => ({ pinned, columns }))

          assert.deepStrictEqual(yield* chosen(), { pinned: ["overdue", "owing"], columns: null })
          yield* ofCustomers.chooseColumns({ ...sam, columns: ["name", "group"] })
          assert.deepStrictEqual(yield* chosen(), {
            pinned: ["overdue", "owing"],
            columns: ["name", "group"],
          })
          yield* ofCustomers.pin({ ...sam, viewIds: [] })
          assert.deepStrictEqual(yield* chosen(), { pinned: [], columns: ["name", "group"] })
          yield* ofCustomers.chooseColumns({ ...sam, columns: null })
          assert.deepStrictEqual(yield* chosen(), { pinned: [], columns: null })
          assert.instanceOf(
            yield* Effect.flip(ofCustomers.chooseColumns({ ...sam, columns: ["salary"] })),
            ListConditionRefused,
          )
          assert.isNull((yield* ofCustomers.list(ana)).columns)
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 120_000 },
)
