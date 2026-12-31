import { and, desc, eq, inArray, notInArray, type SQL, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as Schema from "effect/Schema"

import { billHolds, billSearchText, invoiceLines, invoices } from "../../../../db/schema/billing.ts"
import { Database, wordsMatch } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  legalEntityCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { CustomFieldService } from "../../../../framework/modules/custom-fields/mod.ts"
import {
  compileConditions,
  describeField,
  type ListCondition,
  ListConditionRefused,
  type ListFields,
} from "../../../../framework/modules/list-filters/mod.ts"
import { GeneralLedgerService } from "../../accounting/mod.ts"
import { LegalEntityDayService } from "../../party/mod.ts"
import { SUPPLIER_BILL } from "./bill-fields.ts"
import {
  BillListFieldsInput,
  BillListService,
  CountBillsInput,
  CountBillValuesInput,
  ListBillsInput,
  maxCounted,
  maxCountedValues,
} from "./bill-list-contract.ts"
import { BillingCapabilities } from "./capabilities.ts"

/** A company's own fields share the list of fields under this name. */
const CUSTOM = "custom."

/** The bill was held for this when it was posted, whether or not the hold has ended since. */
const isHeld = (reason: SQL) =>
  sql`exists (
    select from ${billHolds}
    where ${billHolds.tenantId} = ${invoices.tenantId}
      and ${billHolds.invoiceId} = ${invoices.id}
      and ${reason}
  )`

/** What a bill can be filtered by. An index serves every field, or the fields that it is asked with. */
const fields: ListFields = {
  supplier: { kind: "reference", target: "party.party", column: invoices.partyId },
  bill_date: { kind: "date", column: invoices.invoiceDate },
  due_date: { kind: "date", column: invoices.dueDate },
  total: { kind: "money", column: invoices.total },
  open_amount: { kind: "money", column: invoices.openAmount },
  payment: {
    kind: "choice",
    options: {
      open: sql`${invoices.openAmount} > 0`,
      settled: sql`${invoices.openAmount} = 0`,
    },
  },
  held_for: {
    kind: "choice",
    nullable: true,
    beside: isHeld,
    options: {
      quantity: sql`${billHolds.quantityDifference} > 0`,
      price: sql`${billHolds.priceDifference} > 0`,
      lookalike: sql`${billHolds.similarInvoiceId} is not null`,
    },
  },
  "line.product": {
    kind: "reference",
    target: "product.product",
    column: invoiceLines.productId,
    line: true,
  },
  "line.quantity": { kind: "number", column: invoiceLines.quantity, whole: true, line: true },
  "line.unit_price": { kind: "money", column: invoiceLines.unitPrice, line: true },
}

const onLine = (line: SQL) =>
  sql`exists (
    select from ${invoiceLines}
    where ${invoiceLines.tenantId} = ${invoices.tenantId}
      and ${invoiceLines.invoiceId} = ${invoices.id}
      and ${line}
  )`

type Question = Schema.Schema.Type<typeof CountBillsInput>

export const BillListLive = Layer.effect(
  BillListService,
  Effect.gen(function* () {
    const database = yield* Database
    const readsEntity = legalEntityCommand(yield* AuthorizationService)
    const customFields = yield* CustomFieldService
    const ledger = yield* GeneralLedgerService
    const days = yield* LegalEntityDayService

    // The caller was authorized in this legal entity; one that keeps no books has no bills either.
    const currencyOf = (entity: { readonly tenantId: string; readonly legalEntityId: string }) =>
      ledger
        .baseCurrency(entity)
        .pipe(Effect.catchTag("AccountingLegalEntityNotFound", () => Effect.succeed(undefined)))

    const customConditions = (conditions: ReadonlyArray<ListCondition>) =>
      conditions.flatMap((condition) =>
        condition.field.startsWith(CUSTOM)
          ? [{ ...condition, field: condition.field.slice(CUSTOM.length) }]
          : [],
      )

    /** The names of a refusal as the caller writes them. */
    const customRefusal = (refused: ListConditionRefused) =>
      new ListConditionRefused({
        ...refused,
        field: CUSTOM + refused.field,
        allowed:
          refused.wrong === "field" ? refused.allowed.map((key) => CUSTOM + key) : refused.allowed,
      })

    /** The bills that a question is about, and what their matching line has to fit. */
    const compile = Effect.fnUntraced(function* (question: Question) {
      const { tenantId, legalEntityId, conditions = [], search = "" } = question

      const { today } = yield* days.current({ tenantId, legalEntityId }).pipe(
        // The caller was authorized in this legal entity, and its tenant has a time zone.
        Effect.catchTags({ LegalEntityNotFound: Effect.die, TenantTimeZoneUnknown: Effect.die }),
      )

      const { where, line } = yield* compileConditions({
        tenantId,
        fields,
        conditions: conditions.filter(({ field }) => !field.startsWith(CUSTOM)),
        today,
        currency: conditions.some(({ field }) => fields[field]?.kind === "money")
          ? yield* currencyOf(question)
          : undefined,
        onLine,
      })

      const { keep, leaveOut } = yield* customFields
        .matchDocuments({
          tenantId,
          documentType: SUPPLIER_BILL,
          conditions: customConditions(conditions),
          today,
        })
        .pipe(
          Effect.catchTag("ListConditionRefused", (refused) => Effect.fail(customRefusal(refused))),
        )

      const bills = and(
        eq(invoices.tenantId, tenantId),
        eq(invoices.legalEntityId, legalEntityId),
        // Written out, so that the partial indexes of the bills are used.
        sql`${invoices.kind} = 'supplier_bill'`,
        wordsMatch(billSearchText(invoices), search),
        keep === undefined ? undefined : inArray(invoices.id, [...keep]),
        leaveOut.length === 0 ? undefined : notInArray(invoices.id, [...leaveOut]),
        ...where,
      )

      return { bills, line }
    })

    const countOf = Effect.fnUntraced(function* (question: Question) {
      const { bills } = yield* compile(question)

      const [found] = yield* database.query((db) => {
        const rows = db
          .select({ id: invoices.id })
          .from(invoices)
          .where(bills)
          .limit(maxCounted + 1)
          .as("found")

        return question.exact === true
          ? db
              .select({ count: sql<number>`count(*)::int` })
              .from(invoices)
              .where(bills)
          : db.select({ count: sql<number>`count(*)::int` }).from(rows)
      }, "billing.bill_list.count")

      const { count } = found!

      return question.exact === true || count <= maxCounted
        ? { count, more: false }
        : { count: maxCounted, more: true }
    })

    /** The first line of every bill that fits, and how many more do. */
    const matchedLines = Effect.fnUntraced(function* (
      tenantId: string,
      invoiceIds: ReadonlyArray<string>,
      line: SQL | undefined,
    ) {
      if (line === undefined || invoiceIds.length === 0) return new Map()

      const rows = yield* database.query(
        (db) =>
          db
            .selectDistinctOn([invoiceLines.invoiceId], {
              invoiceId: invoiceLines.invoiceId,
              lineId: invoiceLines.id,
              productId: invoiceLines.productId,
              description: invoiceLines.description,
              quantity: invoiceLines.quantity,
              unitPrice: invoiceLines.unitPrice,
              others: sql<number>`(count(*) over (partition by ${invoiceLines.invoiceId}) - 1)::int`,
            })
            .from(invoiceLines)
            .where(
              and(
                eq(invoiceLines.tenantId, tenantId),
                inArray(invoiceLines.invoiceId, [...invoiceIds]),
                line,
              ),
            )
            .orderBy(invoiceLines.invoiceId, invoiceLines.id),
        "billing.bill_list.matched_lines",
      )

      return new Map(rows.map(({ invoiceId, ...matched }) => [invoiceId, matched]))
    })

    return {
      fields: Effect.fn("BillListService.fields")(function* (input) {
        const entity = yield* readsEntity(
          BillListFieldsInput,
          BillingCapabilities.documentRead,
        )(input)

        const currency = yield* currencyOf(entity)

        const custom = yield* customFields.listFilters({
          tenantId: entity.tenantId,
          documentType: SUPPLIER_BILL,
        })

        return [
          ...Object.entries(fields).flatMap(([key, field]) =>
            field.kind === "money" && currency === undefined
              ? []
              : [describeField(key, field, currency)],
          ),
          ...custom.map((field) => ({ ...field, key: CUSTOM + field.key })),
        ]
      }),
      list: Effect.fn("BillListService.list")(function* (input) {
        const decoded = yield* readsEntity(ListBillsInput, BillingCapabilities.documentRead)(input)
        const { tenantId, after, limit = 50 } = decoded
        const { bills, line } = yield* compile(decoded)
        const [date, id] = after?.split("_") ?? []

        const rows = yield* database.query(
          (db) =>
            db
              .select({
                invoiceId: invoices.id,
                number: invoices.number,
                supplierReference: invoices.supplierReference,
                partyId: invoices.partyId,
                invoiceDate: invoices.invoiceDate,
                // Every supplier bill has one (BIL-BILL-8); the column also serves credit notes.
                dueDate: sql<string>`${invoices.dueDate}`,
                total: invoices.total,
                openAmount: invoices.openAmount,
              })
              .from(invoices)
              .where(
                and(
                  bills,
                  after === undefined
                    ? undefined
                    : sql`(${invoices.invoiceDate}, ${invoices.id}) < (${date}::date, ${id}::uuid)`,
                ),
              )
              .orderBy(desc(invoices.invoiceDate), desc(invoices.id))
              .limit(limit + 1),
          "billing.bill_list.page",
        )

        const page = rows.slice(0, limit)
        const last = page.at(-1)

        const matched = yield* matchedLines(
          tenantId,
          page.map(({ invoiceId }) => invoiceId),
          line,
        )

        return {
          bills: page.map((bill) => ({ ...bill, matched: matched.get(bill.invoiceId) ?? null })),
          next:
            rows.length > limit && last !== undefined
              ? `${last.invoiceDate}_${last.invoiceId}`
              : null,
        }
      }),
      count: Effect.fn("BillListService.count")(function* (input) {
        return yield* countOf(
          yield* readsEntity(CountBillsInput, BillingCapabilities.documentRead)(input),
        )
      }),
      countValues: Effect.fn("BillListService.countValues")(function* (input) {
        const decoded = yield* readsEntity(
          CountBillValuesInput,
          BillingCapabilities.documentRead,
        )(input)

        const { tenantId, field, conditions = [], values: asked, ...scope } = decoded
        const others = conditions.filter((condition) => condition.field !== field)
        const question = { ...scope, tenantId, conditions: others }

        if (field === "supplier" && asked === undefined) {
          const { bills } = yield* compile(question)

          const rows = yield* database.query(
            (db) =>
              db
                .select({ value: invoices.partyId, count: sql<number>`count(*)::int` })
                .from(invoices)
                .where(bills)
                .groupBy(invoices.partyId)
                .orderBy(desc(sql`count(*)`), invoices.partyId)
                .limit(maxCountedValues),
            "billing.bill_list.suppliers",
          )

          return rows.map((row) => ({ ...row, more: false }))
        }

        const known = fields[field]
        const values = asked ?? (known?.kind === "choice" ? Object.keys(known.options) : undefined)

        if (values === undefined) {
          return yield* Effect.fail(
            new ListConditionRefused({
              tenantId,
              field,
              wrong: "value",
              allowed: ["the values to count"],
            }),
          )
        }

        return yield* Effect.forEach(
          values,
          (value) =>
            countOf({
              ...question,
              conditions: [...others, { field, operator: "one_of", values: [value] }],
            }).pipe(Effect.map((counted) => ({ value, ...counted }))),
          { concurrency: 4 },
        )
      }),
    }
  }),
)
