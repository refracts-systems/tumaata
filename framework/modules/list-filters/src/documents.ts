import { type AnyColumn, and, asc, desc, eq, inArray, notInArray, type SQL, sql } from "drizzle-orm"
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core"
import * as Effect from "effect/Effect"
import * as Predicate from "effect/Predicate"
import * as Base64Url from "effect/encoding/Base64Url"
import * as Result from "effect/Result"
import type * as Schema from "effect/Schema"

import {
  Database,
  type DatabaseFailure,
  type DrizzleDatabase,
  wordsMatch,
} from "../../../foundation/mod.ts"
import type { Principal } from "../../auth/mod.ts"
import {
  AuthorizationService,
  type CapabilityType,
  legalEntityCommand,
  reachingWarehouses,
  scopedCommand,
} from "../../authorization/mod.ts"
import { codesOf, compileConditions, describeField } from "./conditions.ts"
import type { ListCondition, ListFieldDescription, ListFields } from "./contract.ts"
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

type WarehouseColumns = { readonly id: AnyColumn; readonly legalEntityId: AnyColumn }

/** Who reads the list, and in which legal entity. */
export interface ListScope {
  readonly principal: Schema.Schema.Type<typeof Principal>
  readonly tenantId: string
  readonly legalEntityId: string
  readonly today: string
  /** The warehouses that the reader may see (ADR-0199); undefined when nothing has to be left out. */
  readonly within: (warehouse: WarehouseColumns) => SQL | undefined
  /** Whether a condition is on this field, for an owner that reads its values only then. */
  readonly asks: (field: string) => boolean
}

/** What the owner's query for one page has to use. `position` is what the next page continues after. */
export interface PageQuery {
  readonly scope: ListScope
  readonly where: SQL | undefined
  readonly orderBy: readonly [SQL, SQL]
  readonly limit: number
  readonly position: SQL<string>
}

/**
 * The lines of the documents. Their product, quantity, and price filter the list too (ADR-0288, decision 12), or
 * the account and the amount of a journal.
 */
export interface DocumentLines {
  readonly table: PgTable
  /** The table that has what the line itself does not keep. */
  readonly beside?: { readonly table: PgTable; readonly on: SQL }
  readonly tenantId: AnyPgColumn
  readonly documentId: AnyPgColumn
  readonly id: AnyPgColumn
  readonly product?: AnyPgColumn
  /** The document type whose ids the product takes. */
  readonly productTarget?: string
  readonly quantity?: AnyPgColumn
  readonly description?: AnyPgColumn
  readonly unitPrice?: AnyPgColumn
  readonly account?: AnyPgColumn
  readonly debit?: AnyPgColumn
  readonly credit?: AnyPgColumn
}

/** The newest first, by a date or a moment, or by name. */
export type ListOrder =
  | { readonly newest: AnyPgColumn; readonly instant?: true }
  | { readonly named: AnyPgColumn }

type FieldFailure = ListConditionRefused | DatabaseFailure | Schema.SchemaError

export interface DocumentListOptions<Row, E> {
  /** Names the queries of the list, for example `billing.bill_list`. */
  readonly name: string
  readonly read: CapabilityType
  /**
   * What a grant can be limited to: a legal entity unless said otherwise, a warehouse too for stock (ADR-0199), or
   * nothing for data that the whole company shares.
   */
  readonly limitedTo?: "warehouse" | "nothing"
  readonly documents: {
    readonly table: PgTable
    readonly id: AnyPgColumn
    readonly tenantId: AnyPgColumn
    /** Left out when `only` says which rows belong to the legal entity, or when all of them do. */
    readonly legalEntityId?: AnyPgColumn
  }
  /** Which rows of the table are in the list, written out so that a partial index of them is used. */
  readonly only?: SQL | ((scope: ListScope) => SQL | undefined)
  readonly order: ListOrder
  /** What the search box reads, as the index has it, or how its words find a row through another table. */
  readonly search: SQL | ((words: string) => SQL | undefined)
  readonly fields: ListFields | ((scope: ListScope) => Effect.Effect<ListFields, FieldFailure>)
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

type Scoped = Pick<Question, "principal" | "tenantId" | "legalEntityId">

const lineFields = (lines: DocumentLines | undefined): ListFields => {
  if (lines === undefined) return {}

  const { product, productTarget = "", quantity, unitPrice, account, debit, credit } = lines
  const line = true as const

  return {
    ...(product && {
      "line.product": { kind: "reference", target: productTarget, column: product, line },
    }),
    ...(quantity && { "line.quantity": { kind: "number", column: quantity, whole: true, line } }),
    ...(unitPrice && { "line.unit_price": { kind: "money", column: unitPrice, line } }),
    ...(account && {
      "line.account": { kind: "reference", target: "accounting.account", column: account, line },
    }),
    ...(debit && { "line.debit": { kind: "money", column: debit, line } }),
    ...(credit && { "line.credit": { kind: "money", column: credit, line } }),
  }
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

const everyWarehouse = () => undefined

/** How the rows follow each other, and how the last one of a page is written in the address of the next. */
const orderOf = (order: ListOrder, id: AnyPgColumn) => {
  const column = "named" in order ? order.named : order.newest
  const split = (cursor: string) => [cursor.slice(0, -37), cursor.slice(-36)] as const

  if ("named" in order) {
    return {
      column,
      position: sql<string>`${column}`,
      // The same order without the index of the names, which a search must not walk.
      sorted: sql`(${column} || '')`,
      direction: asc,
      write: (name: string) => `n.${Base64Url.encode(name)}`,
      after: (cursor: string) => {
        const [at, last] = split(cursor)

        const name = at.startsWith("n.")
          ? Result.getOrUndefined(Base64Url.decodeString(at.slice(2)))
          : undefined

        return name === undefined || name.includes("\0")
          ? undefined
          : sql`(${column}, ${id}) > (${name}::text, ${last}::uuid)`
      },
    }
  }

  const instant = order.instant === true
  const kept = instant ? sql`timestamptz` : sql`date`

  return {
    column,
    position: instant
      ? sql<string>`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
      : sql<string>`${column}::text`,
    sorted: sql`extract(epoch from ${column})`,
    direction: desc,
    write: (at: string) => at,
    after: (cursor: string) => {
      const [at, last] = split(cursor)

      return at.startsWith("n.")
        ? undefined
        : sql`(${column}, ${id}) < (${at}::${kept}, ${last}::uuid)`
    },
  }
}

/** A list of documents: its owner says what they are and shows a page; the questions are answered here. */
export const documentList = <Row extends { readonly id: string }, E = never>(
  options: DocumentListOptions<Row, E>,
) =>
  Effect.gen(function* () {
    const database = yield* Database
    const authorization = yield* AuthorizationService
    const entities = yield* ListEntity
    const { documents, lines, custom, read, limitedTo } = options

    const {
      column,
      position,
      sorted,
      direction,
      write,
      after: afterRow,
    } = orderOf(options.order, documents.id)

    /** Decodes a question and authorizes its reader, as far as a grant for this list can be limited. */
    const reading =
      <T extends Scoped>(schema: Schema.Decoder<T>) =>
      (input: Schema.Codec.Encoded<typeof schema>) =>
        limitedTo === "warehouse"
          ? reachingWarehouses(authorization)(
              schema,
              read,
            )(input).pipe(
              Effect.tap(({ decoded, requireSome }) => requireSome(decoded.legalEntityId)),
              Effect.map(({ decoded, within }) => ({ decoded, within })),
            )
          : (limitedTo === "nothing"
              ? scopedCommand(authorization)(schema, read)
              : legalEntityCommand(authorization)(schema, read))(input).pipe(
              Effect.map((decoded) => ({ decoded, within: everyWarehouse })),
            )

    const scopeOf = (
      { principal, tenantId, legalEntityId, conditions = [] }: Question,
      within: ListScope["within"],
      today: string,
    ): ListScope => ({
      principal,
      tenantId,
      legalEntityId,
      today,
      within,
      asks: (field) => conditions.some((condition) => condition.field === field),
    })

    const fieldsFor = (scope: ListScope) =>
      (Predicate.isFunction(options.fields)
        ? options.fields(scope)
        : Effect.succeed(options.fields)
      ).pipe(Effect.map((own): ListFields => ({ ...own, ...lineFields(lines) })))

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
    const askedCurrency = (question: Question, fields: ListFields) =>
      question.conditions?.some(({ field }) => fields[field]?.kind === "money") === true
        ? entities.currency(question)
        : Effect.succeed(undefined)

    /** The documents that a question is about, and what their matching line has to fit. */
    const compile = Effect.fnUntraced(function* (question: Question, within: ListScope["within"]) {
      const { tenantId, legalEntityId, conditions = [], search = "" } = question
      const { today, timeZone } = yield* entities.day({ tenantId, legalEntityId })
      const scope = scopeOf(question, within, today)
      const fields = yield* fieldsFor(scope)
      const currency = yield* askedCurrency(question, fields)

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
        documents.legalEntityId === undefined
          ? undefined
          : eq(documents.legalEntityId, legalEntityId),
        Predicate.isFunction(options.only) ? options.only(scope) : options.only,
        currency === undefined ? undefined : options.inCurrency?.(currency),
        Predicate.isFunction(options.search)
          ? options.search(search)
          : wordsMatch(options.search, search),
        keep === undefined ? undefined : inArray(documents.id, [...keep]),
        leaveOut.length === 0 ? undefined : notInArray(documents.id, [...leaveOut]),
        ...where,
      )

      return { scope, fields, found, line }
    })

    const isSearch = ({ search = "" }: Question) => search.trim() !== ""

    const countOf = Effect.fnUntraced(function* (question: Question, within: ListScope["within"]) {
      const { found } = yield* compile(question, within)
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
            quantity: text(lines.quantity),
            unitPrice: text(lines.unitPrice),
            accountId: text(lines.account),
            debit: text(lines.debit),
            credit: text(lines.credit),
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
    const rank = Effect.fnUntraced(function* (
      question: Question,
      within: ListScope["within"],
      ranked: AnyPgColumn,
    ) {
      const { found } = yield* compile(question, within)

      const rows = yield* database.query(
        (db) =>
          db
            .select({ value: sql<string>`${ranked}`, count: sql<number>`count(*)::int` })
            .from(documents.table)
            .where(and(found, sql`${ranked} is not null`))
            .groupBy(ranked)
            .orderBy(desc(sql`count(*)`), ranked)
            .limit(maxCountedValues),
        `${options.name}.ranked`,
      )

      return rows.map((row) => ({ ...row, more: false }))
    })

    /**
     * A search finds its few documents through the index of the words and sorts them. Ordered by the column itself,
     * PostgreSQL would walk the whole list for them, because it cannot know how rare the words are.
     */
    const orderedBy = (question: Question) => (isSearch(question) ? sorted : column)

    /** The cursor of a list in another order is refused, because it names no place in this one. */
    const following = (tenantId: string, cursor: string | undefined) => {
      if (cursor === undefined) return Effect.succeed(undefined)

      const rest = afterRow(cursor)

      return rest === undefined
        ? Effect.fail(
            new ListConditionRefused({
              tenantId,
              field: "after",
              wrong: "value",
              allowed: ["the `next` of a page of this list"],
            }),
          )
        : Effect.succeed(rest)
    }

    const list: DocumentList<Row, E> = {
      fields: Effect.fn("DocumentList.fields")(function* (input) {
        const { decoded: entity, within } = yield* reading(DescribeListInput)(input)
        const { today } = yield* entities.day(entity)

        // Nothing is asked, so nothing can be refused.
        const fields = yield* fieldsFor(scopeOf(entity, within, today)).pipe(
          Effect.catchTag("ListConditionRefused", Effect.die),
        )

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
        const { decoded, within } = yield* reading(ListDocumentsInput)(input)
        const { tenantId, after, limit = 50 } = decoded
        const rest = yield* following(tenantId, after)
        const { scope, found, line } = yield* compile(decoded, within)

        const rows = yield* database.query(
          (db) =>
            options.page(db, {
              scope,
              where: and(found, rest),
              orderBy: [direction(orderedBy(decoded)), direction(documents.id)],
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
              ? `${write(last.position)}_${last.document.id}`
              : null,
        }
      }),
      count: Effect.fn("DocumentList.count")(function* (input) {
        const { decoded, within } = yield* reading(CountDocumentsInput)(input)

        return yield* countOf(decoded, within)
      }),
      countValues: Effect.fn("DocumentList.countValues")(function* (input) {
        const { decoded, within } = yield* reading(CountDocumentValuesInput)(input)
        const { field, conditions = [], values: asked, ...scope } = decoded
        const others = conditions.filter((condition) => condition.field !== field)
        const question = { ...scope, conditions: others }
        const ranked = options.ranked[field]

        if (ranked !== undefined && asked === undefined) {
          return yield* rank(question, within, ranked)
        }

        const values = asked ?? codesOf((yield* compile(question, within)).fields[field])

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
            countOf(
              {
                ...question,
                conditions: [...others, { field, operator: "one_of", values: [value] }],
              },
              within,
            ).pipe(Effect.map((counted) => ({ value, ...counted }))),
          { concurrency: 4 },
        )
      }),
    }

    return list
  })
