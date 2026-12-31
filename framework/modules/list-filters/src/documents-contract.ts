import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  type DatabaseFailure,
  FinancialMajorAmount,
  PositiveQuantity,
} from "../../../foundation/mod.ts"
import { Principal } from "../../auth/mod.ts"
import type { AuthorizationDenied } from "../../authorization/mod.ts"
import { ListCondition, type ListFieldDescription, ListFieldKey } from "./contract.ts"
import type { ListConditionRefused } from "./errors.ts"

const Uuid = Schema.String.check(Schema.isUUID())
const isDate = Schema.is(CalendarDate)

/** A total and a count per value stop here; the reader sees "1.000+". */
export const maxCounted = 1_000

/** The most values that one read counts. */
export const maxCountedValues = 20

/**
 * The last row of a page: the date, the moment, or the name (`n.` and its Base64URL) that orders the list, and its
 * id. The next page continues after it, without an offset.
 */
export const ListCursor = Schema.String.check(
  Schema.isPattern(
    /^(\d{4}-\d{2}-\d{2}(T([01]\d|2[0-3])(:[0-5]\d){2}\.\d{6}Z)?|n\.[\w-]{1,4000})_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,
  ),
  Schema.makeFilter((cursor: string) => cursor.startsWith("n.") || isDate(cursor.slice(0, 10))),
)

const Scope = { principal: Principal, tenantId: Uuid, legalEntityId: Uuid }

const Question = {
  ...Scope,
  conditions: Schema.optionalKey(Schema.Array(ListCondition)),
  /** Words of what the owner of the list has made searchable, such as the number. */
  search: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
}

export const DescribeListInput = Schema.Struct(Scope)

export const ListDocumentsInput = Schema.Struct({
  ...Question,
  after: Schema.optionalKey(ListCursor),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
})

export const CountDocumentsInput = Schema.Struct({
  ...Question,
  /** Reads the whole number instead of stopping at 1,000. */
  exact: Schema.optionalKey(Schema.Boolean),
})

/** The values to count. */
export const CountedValues = Schema.Array(Schema.String.check(Schema.isMaxLength(80))).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(maxCountedValues),
)

export const CountDocumentValuesInput = Schema.Struct({
  ...Question,
  field: ListFieldKey,
  /** Needed for a field with many values, such as a product: the ones that a search suggests. */
  values: Schema.optionalKey(CountedValues),
})

/** The line that a condition on the content found; `others` counts further lines that fit too. */
export const MatchedLine = Schema.Struct({
  lineId: Uuid,
  productId: Schema.NullOr(Uuid),
  description: Schema.NullOr(Schema.String),
  /** Null on the line of a journal. */
  quantity: Schema.NullOr(PositiveQuantity),
  /** Null in a list whose lines have no price, such as deliveries. */
  unitPrice: Schema.NullOr(FinancialMajorAmount),
  /** The account of a journal line, with its amount on one side; null in every other list. */
  accountId: Schema.NullOr(Uuid),
  debit: Schema.NullOr(FinancialMajorAmount),
  credit: Schema.NullOr(FinancialMajorAmount),
  others: Schema.Int,
})

export type MatchedLine = Schema.Schema.Type<typeof MatchedLine>

/** One page of a list in its order; `row` is what the owner shows of a document. */
export const listPage = <const Row extends Schema.Struct.Fields>(row: Row) =>
  Schema.Struct({
    documents: Schema.Array(
      Schema.Struct({
        ...row,
        /** Why the document is in the list, when that is in no column (ADR-0288). */
        matched: Schema.NullOr(MatchedLine),
      }),
    ),
    /** Continues the list; null after the last document. */
    next: Schema.NullOr(ListCursor),
  })

export interface ListPage<Row> {
  readonly documents: ReadonlyArray<Row & { readonly matched: MatchedLine | null }>
  readonly next: string | null
}

export const ListCount = Schema.Struct({
  count: Schema.Int,
  /** There are more than were counted. */
  more: Schema.Boolean,
})

export type ListCount = Schema.Schema.Type<typeof ListCount>

/** The documents with a value, under the conditions on the other fields. */
export const ListValueCount = Schema.Struct({ value: Schema.String, ...ListCount.fields })

export type ListValueCount = Schema.Schema.Type<typeof ListValueCount>

/** Why a read that asks no question can fail. */
export type ListFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

type Asking<Input, Answer, E> = (
  input: Input,
) => Effect.Effect<Answer, ListConditionRefused | ListFailure | E>

/** The rows that one legal entity works with, filtered by the fields that their owner declares (ADR-0288). */
export interface DocumentList<Row, E = never> {
  readonly fields: (
    input: Schema.Codec.Encoded<typeof DescribeListInput>,
  ) => Effect.Effect<ReadonlyArray<ListFieldDescription>, ListFailure>
  readonly list: Asking<Schema.Codec.Encoded<typeof ListDocumentsInput>, ListPage<Row>, E>
  readonly count: Asking<Schema.Codec.Encoded<typeof CountDocumentsInput>, ListCount, E>
  readonly countValues: Asking<
    Schema.Codec.Encoded<typeof CountDocumentValuesInput>,
    ReadonlyArray<ListValueCount>,
    E
  >
}

type Entity = { readonly tenantId: string; readonly legalEntityId: string }

/**
 * What a list asks about its legal entity: the day there, for "is past", and the currency of its amounts. The
 * application answers it from the modules that own them, for a caller that the list has authorized.
 */
export interface ListEntity {
  readonly day: (
    entity: Entity,
  ) => Effect.Effect<{ readonly today: string; readonly timeZone: string }, DatabaseFailure>
  /** Undefined while the entity keeps no books. */
  readonly currency: (entity: Entity) => Effect.Effect<string | undefined, DatabaseFailure>
}

export const ListEntity = Context.Service<ListEntity>("tumaata/ListEntity")
