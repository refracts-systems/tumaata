import { and, desc, eq, inArray, notInArray, type SQL, sql } from "drizzle-orm"
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import {
  Database,
  type DatabaseFailure,
  type DrizzleDatabase,
  wordsMatch,
} from "../../../foundation/mod.ts"
import {
  AuthorizationService,
  type CapabilityType,
  legalEntityCommand,
} from "../../authorization/mod.ts"
import { compileConditions, describeField } from "./conditions.ts"
import type { ListCondition, ListField, ListFieldDescription, ListFields } from "./contract.ts"
import {
  CountDocumentsInput,
  CountDocumentValuesInput,
  DescribeListInput,
  type DocumentList,
  ListDocumentsInput,
  ListEntity,
  maxCounted,
  maxCountedValues,
} from "./documents-contract.ts"
import { ListConditionRefused } from "./errors.ts"

/** A company's own fields share the list of fields under this name. */
const CUSTOM = "custom."

/** The answer of the custom-fields module: the documents to keep, and those to leave out. */
interface Matching {
  readonly keep?: ReadonlyArray<string> | undefined
  readonly leaveOut: ReadonlyArray<string>
}

/** What the owner's query for one page has to use. `position` is what the next page continues after. */
export interface PageQuery {
  readonly where: SQL | undefined
  readonly orderBy: readonly [SQL, SQL]
  readonly limit: number
  readonly position: SQL<string>
}

/** The lines of the documents. Their product, quantity, and price filter the list too (ADR-0288, decision 12). */
export interface DocumentLines {
  readonly table: PgTable
  /** The table that has what the line itself does not keep. */
  readonly beside?: { readonly table: PgTable; readonly on: SQL }
  readonly tenantId: AnyPgColumn
  readonly documentId: AnyPgColumn
  readonly id: AnyPgColumn
  readonly product: AnyPgColumn
  /** The document type whose ids the product takes. */
  readonly productTarget: string
  readonly quantity: AnyPgColumn
  readonly description?: AnyPgColumn
  readonly unitPrice?: AnyPgColumn
}

export interface DocumentListOptions<Row, E> {
  /** Names the queries of the list, for example `billing.bill_list`. */
  readonly name: string
  readonly read: CapabilityType
  readonly documents: {
    readonly table: PgTable
    readonly id: AnyPgColumn
    readonly tenantId: AnyPgColumn
    readonly legalEntityId: AnyPgColumn
  }
  /** Which rows of the table are in the list, written out so that a partial index of them is used. */
  readonly only?: SQL
  /** The date or the moment that orders the list, the newest first. */
  readonly newest: { readonly column: AnyPgColumn; readonly instant?: true }
  /** What the search box reads, as the index has it. */
  readonly search: SQL
  readonly fields: ListFields
  /** The documents whose amounts are in this currency, for an owner that keeps others too. */
  readonly inCurrency?: (currency: string) => SQL | undefined
  /** References with few enough values to count them all, by the column on the document. */
  readonly ranked: Readonly<Record<string, AnyPgColumn>>
  /** What is inside a document. A document without lines, such as a payment, has none. */
  readonly lines?: DocumentLines
  /** The fields that a company added to the document, for an owner that has released them. */
  readonly custom?: {
    readonly fields: (
      tenantId: string,
    ) => Effect.Effect<ReadonlyArray<ListFieldDescription>, DatabaseFailure | Schema.SchemaError>
    readonly match: (question: {
      readonly tenantId: string
      readonly conditions: ReadonlyArray<ListCondition>
      readonly today: string
    }) => Effect.Effect<Matching, E | ListConditionRefused | DatabaseFailure | Schema.SchemaError>
  }
  readonly page: (
    database: DrizzleDatabase,
    query: PageQuery,
  ) => Promise<ReadonlyArray<{ readonly document: Row; readonly position: string }>>
}

type Question = Schema.Schema.Type<typeof CountDocumentsInput>

const lineFields = (lines: DocumentLines | undefined): ListFields => {
  if (lines === undefined) return {}

  const { product, productTarget, quantity, unitPrice } = lines

  const counted: ListFields = {
    "line.product": { kind: "reference", target: productTarget, column: product, line: true },
    "line.quantity": { kind: "number", column: quantity, whole: true, line: true },
  }

  return unitPrice === undefined
    ? counted
    : { ...counted, "line.unit_price": { kind: "money", column: unitPrice, line: true } }
}

const joinedTo = ({ table, beside }: DocumentLines) =>
  beside === undefined ? sql`${table}` : sql`${table} inner join ${beside.table} on ${beside.on}`

const text = (column: AnyPgColumn | undefined) =>
  column === undefined ? sql<string | null>`null::text` : sql<string | null>`${column}::text`

/** The names of a refusal as the caller writes them. */
const customRefusal = (refused: ListConditionRefused) =>
  new ListConditionRefused({
    ...refused,
    field: CUSTOM + refused.field,
    allowed:
      refused.wrong === "field" ? refused.allowed.map((key) => CUSTOM + key) : refused.allowed,
  })

const isRefused = (error: unknown): error is ListConditionRefused =>
  error instanceof ListConditionRefused

const optionsOf = (field: ListField | undefined) =>
  field?.kind === "choice" ? Object.keys(field.options) : undefined

/** A list of documents: its owner says what they are and shows a page; the questions are answered here. */
export const documentList = <Row extends { readonly id: string }, E = never>(
  options: DocumentListOptions<Row, E>,
) =>
  Effect.gen(function* () {
    const database = yield* Database
    const readsEntity = legalEntityCommand(yield* AuthorizationService)
    const entities = yield* ListEntity
    const { documents, lines, custom, newest } = options
    const fields = { ...options.fields, ...lineFields(lines) }

    const onLine = (line: SQL) =>
      lines === undefined
        ? sql`false`
        : sql`exists (
        select from ${joinedTo(lines)}
        where ${lines.tenantId} = ${documents.tenantId}
          and ${lines.documentId} = ${documents.id}
          and ${line}
      )`

    const customMatching = Effect.fnUntraced(function* (
      { tenantId, conditions = [] }: Question,
      today: string,
    ) {
      const asked = conditions.flatMap((condition) =>
        condition.field.startsWith(CUSTOM)
          ? [{ ...condition, field: condition.field.slice(CUSTOM.length) }]
          : [],
      )

      const matching: Matching =
        custom === undefined || asked.length === 0
          ? { leaveOut: [] }
          : yield* custom
              .match({ tenantId, conditions: asked, today })
              .pipe(Effect.mapError((error) => (isRefused(error) ? customRefusal(error) : error)))

      return matching
    })

    /** The currency of the amounts that are asked about, and nothing when none is. */
    const askedCurrency = (question: Question) =>
      question.conditions?.some(({ field }) => fields[field]?.kind === "money") === true
        ? entities.currency(question)
        : Effect.succeed(undefined)

    /** The documents that a question is about, and what their matching line has to fit. */
    const compile = Effect.fnUntraced(function* (question: Question) {
      const { tenantId, legalEntityId, conditions = [], search = "" } = question
      const { today, timeZone } = yield* entities.day({ tenantId, legalEntityId })
      const currency = yield* askedCurrency(question)

      const { where, line } = yield* compileConditions({
        tenantId,
        fields,
        // Only a list with fields of the company hands those conditions on; another one refuses them.
        conditions: conditions.filter(
          ({ field }) => custom === undefined || !field.startsWith(CUSTOM),
        ),
        today,
        timeZone,
        currency,
        onLine,
      })

      const { keep, leaveOut } = yield* customMatching(question, today)

      const found = and(
        eq(documents.tenantId, tenantId),
        eq(documents.legalEntityId, legalEntityId),
        options.only,
        currency === undefined ? undefined : options.inCurrency?.(currency),
        wordsMatch(options.search, search),
        keep === undefined ? undefined : inArray(documents.id, [...keep]),
        leaveOut.length === 0 ? undefined : notInArray(documents.id, [...leaveOut]),
        ...where,
      )

      return { found, line }
    })

    const isSearch = ({ search = "" }: Question) => search.trim() !== ""

    const countOf = Effect.fnUntraced(function* (question: Question) {
      const { found } = yield* compile(question)
      const exact = question.exact === true
      const total = { count: sql<number>`count(*)::int` }

      const [counted] = yield* database.query((db) => {
        const some = db
          .select({ id: documents.id })
          .from(documents.table)
          .where(found)
          .limit(maxCounted + 1)
          .as("found")

        // Stopping early would make PostgreSQL look for rare words from the first row on.
        return exact || isSearch(question)
          ? db.select(total).from(documents.table).where(found)
          : db.select(total).from(some)
      }, `${options.name}.count`)

      const { count } = counted!

      return exact || count <= maxCounted
        ? { count, more: false }
        : { count: maxCounted, more: true }
    })

    /** The first line of every document that fits, and how many more do. */
    const matchedLines = Effect.fnUntraced(function* (
      tenantId: string,
      ids: ReadonlyArray<string>,
      line: SQL | undefined,
    ) {
      if (lines === undefined || line === undefined || ids.length === 0) return new Map()

      const { beside } = lines

      const rows = yield* database.query((db) => {
        const read = db
          .selectDistinctOn([lines.documentId], {
            documentId: sql<string>`${lines.documentId}`,
            lineId: sql<string>`${lines.id}`,
            productId: text(lines.product),
            description: text(lines.description),
            quantity: sql<string>`${lines.quantity}::text`,
            unitPrice: text(lines.unitPrice),
            others: sql<number>`(count(*) over (partition by ${lines.documentId}) - 1)::int`,
          })
          .from(lines.table)
          .$dynamic()

        return (beside === undefined ? read : read.innerJoin(beside.table, beside.on))
          .where(and(eq(lines.tenantId, tenantId), inArray(lines.documentId, [...ids]), line))
          .orderBy(lines.documentId, lines.id)
      }, `${options.name}.matched_lines`)

      return new Map(rows.map(({ documentId, ...matched }) => [documentId, matched]))
    })

    /** Every value of a reference with the most documents first, when nobody named the values. */
    const rank = Effect.fnUntraced(function* (question: Question, column: AnyPgColumn) {
      const { found } = yield* compile(question)

      const rows = yield* database.query(
        (db) =>
          db
            .select({ value: sql<string>`${column}`, count: sql<number>`count(*)::int` })
            .from(documents.table)
            .where(found)
            .groupBy(column)
            .orderBy(desc(sql`count(*)`), column)
            .limit(maxCountedValues),
        `${options.name}.ranked`,
      )

      return rows.map((row) => ({ ...row, more: false }))
    })

    const kept = newest.instant === true ? sql`timestamptz` : sql`date`

    const position =
      newest.instant === true
        ? sql<string>`to_char(${newest.column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
        : sql<string>`${newest.column}::text`

    /**
     * A search finds its few documents through the index of the words and sorts them. Ordered by the column itself,
     * PostgreSQL would walk the whole list for them, because it cannot know how rare the words are.
     */
    const orderedBy = (question: Question) =>
      isSearch(question) ? sql`extract(epoch from ${newest.column})` : newest.column

    const following = (after: string | undefined) => {
      if (after === undefined) return undefined

      const [at, id] = after.split("_")

      return sql`(${newest.column}, ${documents.id}) < (${at}::${kept}, ${id}::uuid)`
    }

    return {
      fields: Effect.fn("DocumentList.fields")(function* (input) {
        const entity = yield* readsEntity(DescribeListInput, options.read)(input)
        const currency = yield* entities.currency(entity)
        const added = custom === undefined ? [] : yield* custom.fields(entity.tenantId)

        return [
          ...Object.entries(fields).flatMap(([key, field]) =>
            field.kind === "money" && currency === undefined
              ? []
              : [describeField(key, field, currency)],
          ),
          ...added.map((field) => ({ ...field, key: CUSTOM + field.key })),
        ]
      }),
      list: Effect.fn("DocumentList.list")(function* (input) {
        const decoded = yield* readsEntity(ListDocumentsInput, options.read)(input)
        const { tenantId, after, limit = 50 } = decoded
        const { found, line } = yield* compile(decoded)

        const rows = yield* database.query(
          (db) =>
            options.page(db, {
              where: and(found, following(after)),
              orderBy: [desc(orderedBy(decoded)), desc(documents.id)],
              limit: limit + 1,
              position,
            }),
          `${options.name}.page`,
        )

        const page = rows.slice(0, limit)
        const last = page.at(-1)

        const matched = yield* matchedLines(
          tenantId,
          page.map(({ document }) => document.id),
          line,
        )

        return {
          documents: page.map(({ document }) => ({
            ...document,
            matched: matched.get(document.id) ?? null,
          })),
          next:
            rows.length > limit && last !== undefined
              ? `${last.position}_${last.document.id}`
              : null,
        }
      }),
      count: Effect.fn("DocumentList.count")(function* (input) {
        return yield* countOf(yield* readsEntity(CountDocumentsInput, options.read)(input))
      }),
      countValues: Effect.fn("DocumentList.countValues")(function* (input) {
        const decoded = yield* readsEntity(CountDocumentValuesInput, options.read)(input)
        const { field, conditions = [], values: asked, ...scope } = decoded
        const others = conditions.filter((condition) => condition.field !== field)
        const question = { ...scope, conditions: others }
        const ranked = options.ranked[field]

        if (ranked !== undefined && asked === undefined) return yield* rank(question, ranked)

        const values = asked ?? optionsOf(fields[field])

        if (values === undefined) {
          return yield* Effect.fail(
            new ListConditionRefused({
              tenantId: scope.tenantId,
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
    } satisfies DocumentList<Row, E>
  })
