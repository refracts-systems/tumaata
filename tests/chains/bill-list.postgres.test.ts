import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as TestClock from "effect/testing/TestClock"

import { AccountingCapabilities } from "../../erp/modules/accounting/mod.ts"
import {
  BillDueBeforeItsDate,
  BillFields,
  BillingCapabilities,
  BillingDocumentIdInUse,
  BillingService,
  BillListService,
} from "../../erp/modules/billing/mod.ts"
import { InventoryCapabilities } from "../../erp/modules/inventory/mod.ts"
import { PartyCapabilities } from "../../erp/modules/party/mod.ts"
import { ProcurementCapabilities } from "../../erp/modules/procurement/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import { SettlementCapabilities, SettlementService } from "../../erp/modules/settlement/mod.ts"
import { TaxCapabilities } from "../../erp/modules/tax/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { AuthorizationDenied } from "../../framework/modules/authorization/mod.ts"
import { CustomFieldNotDefined } from "../../framework/modules/custom-fields/mod.ts"
import {
  type ListCondition,
  ListConditionRefused,
} from "../../framework/modules/list-filters/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { purchasingFixture } from "../support/purchasing-fixture.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const clerk = person("payables")
const visitor = person("visitor")

const capabilities = [
  AccountingCapabilities,
  BillingCapabilities,
  InventoryCapabilities,
  PartyCapabilities,
  ProcurementCapabilities,
  ProductCapabilities,
  SettlementCapabilities,
  TaxCapabilities,
].flatMap((owner) => Object.values(owner))

// [BIL-BILL-8] [BIL-LIST-1] [BIL-LIST-2] [BIL-LIST-3] ADR-0288
it.effect.skipIf(databaseUrl === undefined)(
  "filters supplier bills by their own fields, their lines, and the company's fields",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)
        const scope = { principal: clerk, tenantId }

        const grants = capabilities.map((capability) => ({
          userAccountId: clerk.userAccountId,
          tenantId,
          capability,
        }))

        yield* Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse("2026-12-20T03:00:00Z"))
          const billing = yield* BillingService
          const list = yield* BillListService
          const fields = yield* BillFields
          const products = yield* ProductService
          const { supplier, order } = yield* purchasingFixture(scope, legalEntityId)

          const product = (code: string) =>
            products
              .createProduct({ ...scope, code, name: code, type: "service" })
              .pipe(Effect.map(({ id }) => id))

          const cement = yield* product("SEMEN")
          const nails = yield* product("PAKU")
          const one = yield* supplier("PT Satu")
          const two = yield* supplier("PT Dua")

          const cementOrder = yield* order(one.accountId, { quantity: "500", productId: cement })
          const nailOrder = yield* order(one.accountId, { quantity: "500", productId: nails })
          const other = yield* order(two.accountId, { quantity: "500", productId: cement })

          for (const { receive } of [cementOrder, nailOrder, other]) {
            yield* receive("400", "2026-12-01")
          }

          const settlement = yield* SettlementService

          const month = yield* settlement.createPaymentTerm({
            ...scope,
            code: "NET30",
            name: "30 hari",
            netDays: 30,
          })

          yield* settlement.assignPartyTerm({
            ...scope,
            partyId: one.partyId,
            side: "payable",
            paymentTermId: month.id,
            onlyIfNone: true,
          })

          // Five bags of cement and 200 boxes of nails: neither line is more than 100 of cement.
          const mixedBill = {
            ...scope,
            billId: uuidv7(),
            billDate: "2026-12-10",
            dueDate: "2026-12-31",
            supplierReference: "CAMPUR",
            orders: [cementOrder, nailOrder].map(
              ({ purchaseOrderId, purchaseOrderLineId }, at) => ({
                purchaseOrderId,
                lines: [
                  { purchaseOrderLineId, quantity: at === 0 ? "5" : "200", unitPrice: "100.00" },
                ],
              }),
            ),
          }

          const mixed = yield* billing.billPurchaseOrders(mixedBill)

          const large = yield* cementOrder.bill("BESAR", { quantity: "120" }, "2026-12-12")
          const small = yield* other.bill("KECIL", { quantity: "40" }, "2026-12-14")

          const dear = yield* other.bill(
            "MAHAL",
            { quantity: "2", unitPrice: "900.00" },
            "2026-12-19",
          )

          const names = new Map([
            [mixed.id, "mixed"],
            [large.id, "large"],
            [small.id, "small"],
            [dear.id, "dear"],
          ])

          const page = (...conditions: ReadonlyArray<ListCondition>) =>
            list.list({ ...scope, legalEntityId, conditions })

          const find = (...conditions: ReadonlyArray<ListCondition>) =>
            page(...conditions).pipe(
              Effect.map(({ documents }) => documents.map(({ id }) => names.get(id))),
            )

          const refused = (condition: ListCondition) =>
            Effect.flip(find(condition)).pipe(
              Effect.map((error) => {
                assert.instanceOf(error, ListConditionRefused)

                return [error.field, error.wrong, error.allowed] as const
              }),
            )

          const contains = (...values: ReadonlyArray<string>) =>
            ({ field: "line.product", operator: "one_of", values }) as const

          const moreThan = (value: string) =>
            ({ field: "line.quantity", operator: "above", value }) as const

          // ---- The bill's own fields, the newest first.
          assert.deepStrictEqual(yield* find(), ["dear", "small", "large", "mixed"])
          assert.deepStrictEqual(
            yield* find({ field: "supplier", operator: "one_of", values: [one.partyId] }),
            ["large", "mixed"],
          )
          assert.deepStrictEqual(
            yield* find({ field: "supplier", operator: "none_of", values: [one.partyId] }),
            ["dear", "small"],
          )
          assert.deepStrictEqual(
            yield* find({
              field: "total",
              operator: "between",
              from: "1800.00",
              to: "4000.00",
              currency: "IDR",
            }),
            ["dear", "small"],
          )
          assert.deepStrictEqual(
            yield* find({ field: "bill_date", operator: "before", value: "2026-12-12" }),
            ["mixed"],
          )
          assert.deepStrictEqual(
            yield* find({ field: "held_for", operator: "one_of", values: ["price"] }),
            ["dear"],
          )
          assert.deepStrictEqual(yield* find({ field: "held_for", operator: "empty" }), [
            "small",
            "large",
            "mixed",
          ])
          assert.deepStrictEqual(
            yield* find({ field: "payment", operator: "one_of", values: ["settled"] }),
            [],
          )

          // ---- The due date is that of the paper, or else the one the supplier's terms gave that day.
          yield* settlement.changePaymentTerm({
            ...scope,
            paymentTermId: month.id,
            name: "60 hari",
            netDays: 60,
            reason: "Kesepakatan baru",
          })
          assert.deepStrictEqual(
            (yield* page()).documents.map(({ dueDate }) => dueDate),
            ["2026-12-19", "2026-12-14", "2027-01-11", "2026-12-31"],
          )
          assert.strictEqual(large.dueDate, "2027-01-11")
          assert.deepStrictEqual(yield* find({ field: "due_date", operator: "past" }), [
            "dear",
            "small",
          ])
          assert.deepStrictEqual(
            yield* find({ field: "due_date", operator: "next_days", days: 14 }),
            ["mixed"],
          )

          // A repeated request returns the bill, unless it now says another day.
          const { dueDate: _asked, ...withoutDueDate } = mixedBill
          assert.strictEqual((yield* billing.billPurchaseOrders(withoutDueDate)).id, mixed.id)
          assert.instanceOf(
            yield* Effect.flip(billing.billPurchaseOrders({ ...mixedBill, dueDate: "2027-01-05" })),
            BillingDocumentIdInUse,
          )
          assert.instanceOf(
            yield* Effect.flip(
              billing.billPurchaseOrders({
                ...mixedBill,
                billId: uuidv7(),
                supplierReference: "MUNDUR",
                dueDate: "2026-12-09",
              }),
            ),
            BillDueBeforeItsDate,
          )

          // ---- What is inside. Both conditions are about one line, and the row says which.
          assert.deepStrictEqual(yield* find(contains(cement)), ["dear", "small", "large", "mixed"])
          assert.deepStrictEqual(yield* find(moreThan("100")), ["large", "mixed"])

          // Units are whole, so more than 119.5 is 120 and up, and less than 5.5 is 5 and down.
          assert.deepStrictEqual(yield* find(contains(cement), moreThan("119.5")), ["large"])
          assert.deepStrictEqual(
            yield* find(contains(cement), {
              field: "line.quantity",
              operator: "between",
              from: "4.5",
              to: "5.5",
            }),
            ["mixed"],
          )

          const [found, ...rest] = (yield* page(contains(cement), moreThan("100"))).documents
          assert.lengthOf(rest, 0)
          assert.strictEqual(found!.id, large.id)
          assert.deepInclude(found!.matched, {
            productId: cement,
            quantity: "120",
            unitPrice: "100.00",
            accountId: null,
            debit: null,
            credit: null,
            others: 0,
          })

          assert.deepInclude((yield* page(contains(cement, nails))).documents.at(-1)!.matched, {
            others: 1,
          })
          assert.deepStrictEqual(
            yield* find({ field: "line.product", operator: "none_of", values: [nails] }),
            ["dear", "small", "large"],
          )
          assert.strictEqual((yield* page()).documents[0]!.matched, null)

          // ---- The search box reads both numbers, and the next page continues after the last row.
          const searched = yield* list.list({ ...scope, legalEntityId, search: "besar" })
          assert.deepStrictEqual(
            searched.documents.map(({ number }) => number),
            [large.number],
          )

          const first = yield* list.list({ ...scope, legalEntityId, limit: 3 })
          const second = yield* list.list({ ...scope, legalEntityId, limit: 3, after: first.next! })
          assert.deepStrictEqual(
            second.documents.map(({ id }) => id),
            [mixed.id],
          )
          assert.strictEqual(second.next, null)

          // ---- Counts leave out the conditions on the field that is open.
          const question = { ...scope, legalEntityId }
          assert.deepStrictEqual(
            yield* list.count({ ...question, conditions: [contains(cement), moreThan("100")] }),
            { count: 1, more: false },
          )
          assert.strictEqual((yield* list.count({ ...question, exact: true })).count, 4)
          assert.sameDeepMembers(
            [
              ...(yield* list.countValues({
                ...question,
                field: "supplier",
                conditions: [
                  moreThan("100"),
                  { field: "supplier", operator: "one_of", values: [two.partyId] },
                ],
              })),
            ],
            [{ value: one.partyId, count: 2, more: false }],
          )
          assert.deepStrictEqual(
            yield* list.countValues({
              ...question,
              field: "line.product",
              values: [cement, nails],
              conditions: [moreThan("100")],
            }),
            [
              { value: cement, count: 1, more: false },
              { value: nails, count: 1, more: false },
            ],
          )
          assert.instanceOf(
            yield* Effect.flip(list.countValues({ ...question, field: "line.product" })),
            ListConditionRefused,
          )

          // ---- The company's own fields: every operator, beside the owner's.
          const define = (key: string, kind: "text" | "number" | "date" | "boolean") =>
            fields.defineField({ ...scope, key, label: key, kind })

          yield* fields.defineField({
            ...scope,
            key: "project",
            label: "Proyek",
            kind: "choice",
            choices: ["cikarang", "kapal"],
          })
          yield* define("budget", "number")
          yield* define("handover", "date")
          yield* define("urgent", "boolean")
          yield* define("remark", "text")

          const set = (documentId: string, values: Readonly<Record<string, string | boolean>>) =>
            fields.setValues({ ...scope, documentId, values })

          yield* set(large.id, { project: "cikarang", budget: "9.5", handover: "2026-12-25" })
          yield* set(small.id, { project: "kapal", budget: "100", handover: "2026-12-01" })
          yield* set(dear.id, { project: "cikarang", urgent: true, budget: "10" })
          yield* set(dear.id, { budget: "11" })

          const project = (operator: "one_of" | "none_of", value: string) =>
            ({ field: "custom.project", operator, values: [value] }) as const

          assert.deepStrictEqual(yield* find(project("one_of", "cikarang")), ["dear", "large"])
          assert.deepStrictEqual(yield* find(project("none_of", "cikarang")), ["small", "mixed"])
          assert.deepStrictEqual(yield* find({ field: "custom.project", operator: "empty" }), [
            "mixed",
          ])
          assert.deepStrictEqual(yield* find({ field: "custom.handover", operator: "filled" }), [
            "small",
            "large",
          ])
          // As numbers: 9.5 is less than 11, and as text it would not be.
          assert.deepStrictEqual(
            yield* find({ field: "custom.budget", operator: "below", value: "11" }),
            ["large"],
          )
          assert.deepStrictEqual(
            yield* find(
              { field: "custom.budget", operator: "above", value: "10" },
              { field: "custom.budget", operator: "below", value: "50" },
              project("one_of", "cikarang"),
            ),
            ["dear"],
          )
          assert.deepStrictEqual(
            yield* find({ field: "custom.handover", operator: "next_days", days: 7 }),
            ["large"],
          )
          assert.deepStrictEqual(yield* find({ field: "custom.handover", operator: "past" }), [
            "small",
          ])
          assert.deepStrictEqual(
            yield* find({ field: "custom.urgent", operator: "one_of", values: ["true"] }),
            ["dear"],
          )
          assert.deepStrictEqual(
            yield* find(project("one_of", "cikarang"), contains(cement), moreThan("100")),
            ["large"],
          )

          // ---- What the list has not is refused with what it has; text is searched, not filtered.
          const custom = ["custom.project", "custom.budget", "custom.handover", "custom.urgent"]
          assert.deepStrictEqual(yield* refused({ field: "custom.remark", operator: "filled" }), [
            "custom.remark",
            "field",
            custom,
          ])
          assert.deepStrictEqual(yield* refused(project("one_of", "bali")), [
            "custom.project",
            "value",
            ["cikarang", "kapal"],
          ])
          assert.deepStrictEqual(
            yield* refused({ field: "total", operator: "above", value: "1", currency: "USD" }),
            ["total", "value", ["IDR"]],
          )

          const described = yield* list.fields(question)
          assert.deepStrictEqual(
            described.map(({ key }) => key),
            [
              "supplier",
              "bill_date",
              "due_date",
              "total",
              "open_amount",
              "payment",
              "held_for",
              "line.product",
              "line.quantity",
              "line.unit_price",
              ...custom,
            ],
          )
          assert.deepInclude(
            described.find(({ key }) => key === "custom.project"),
            {
              group: "custom",
              label: "Proyek",
              operators: ["one_of", "none_of", "filled", "empty"],
            },
          )

          // ---- Without the right to read bills there is no list, no count, and no field.
          const outside = { ...question, principal: visitor }
          assert.instanceOf(yield* Effect.flip(list.list(outside)), AuthorizationDenied)
          assert.instanceOf(yield* Effect.flip(list.count(outside)), AuthorizationDenied)
          assert.instanceOf(yield* Effect.flip(list.fields(outside)), AuthorizationDenied)
          assert.instanceOf(
            yield* Effect.flip(set(large.id, { nothing: "x" })),
            CustomFieldNotDefined,
          )
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 120_000 },
)
