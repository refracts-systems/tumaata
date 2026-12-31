import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  type DatabaseFailure,
  FinancialMajorAmount,
  PositiveQuantity,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import type { CustomFieldFilterTooBroad } from "../../../../framework/modules/custom-fields/mod.ts"
import {
  ListCondition,
  type ListConditionRefused,
  type ListFieldDescription,
  ListFieldKey,
} from "../../../../framework/modules/list-filters/mod.ts"

const Uuid = Schema.String.check(Schema.isUUID())

/** A total and a count per value stop here; the reader sees "1.000+". */
export const maxCounted = 1_000

/** The most values that one read counts. */
export const maxCountedValues = 20

/** The last row of a page: its date and id. The next page continues after it, without an offset. */
export const BillListCursor = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/),
)

const Scope = { principal: Principal, tenantId: Uuid, legalEntityId: Uuid }

const Question = {
  ...Scope,
  conditions: Schema.optionalKey(Schema.Array(ListCondition)),
  /** Words of the bill's number or the supplier's. */
  search: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
}

export const BillListFieldsInput = Schema.Struct(Scope)

export const ListBillsInput = Schema.Struct({
  ...Question,
  after: Schema.optionalKey(BillListCursor),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
})

export const CountBillsInput = Schema.Struct({
  ...Question,
  /** Reads the whole number instead of stopping at 1,000. */
  exact: Schema.optionalKey(Schema.Boolean),
})

export const CountBillValuesInput = Schema.Struct({
  ...Question,
  field: ListFieldKey,
  /** Needed for a field with many values, such as a product: the ones that a search suggests. */
  values: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isMaxLength(80))).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(maxCountedValues),
    ),
  ),
})

/** The line that a condition on the content found; `others` counts further lines that fit too. */
export const MatchedBillLine = Schema.Struct({
  lineId: Uuid,
  productId: Schema.NullOr(Uuid),
  description: Schema.String,
  quantity: PositiveQuantity,
  unitPrice: FinancialMajorAmount,
  others: Schema.Int,
})

export type MatchedBillLine = Schema.Schema.Type<typeof MatchedBillLine>

export const ListedBill = Schema.Struct({
  invoiceId: Uuid,
  number: Schema.String,
  supplierReference: Schema.NullOr(Schema.String),
  partyId: Uuid,
  invoiceDate: CalendarDate,
  dueDate: CalendarDate,
  total: FinancialMajorAmount,
  openAmount: FinancialMajorAmount,
  /** Why the bill is in the list, when that is in no column (ADR-0288). */
  matched: Schema.NullOr(MatchedBillLine),
})

export type ListedBill = Schema.Schema.Type<typeof ListedBill>

/** The newest bills first. */
export const BillPage = Schema.Struct({
  bills: Schema.Array(ListedBill),
  /** Continues the list; null after the last bill. */
  next: Schema.NullOr(BillListCursor),
})

export type BillPage = Schema.Schema.Type<typeof BillPage>

export const BillCount = Schema.Struct({
  count: Schema.Int,
  /** There are more than were counted. */
  more: Schema.Boolean,
})

export type BillCount = Schema.Schema.Type<typeof BillCount>

/** The bills with a value, under the conditions on the other fields. */
export const BillValueCount = Schema.Struct({ value: Schema.String, ...BillCount.fields })

export type BillValueCount = Schema.Schema.Type<typeof BillValueCount>

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

/** Why a read that asks no question can fail. */
export type BillListFailure = CommonFailure

type QuestionFailure = ListConditionRefused | CustomFieldFilterTooBroad | CommonFailure

/** The supplier bills of a legal entity, filtered by the fields that Billing declares (BIL-LIST-1). */
export interface BillListService {
  readonly fields: (
    input: Schema.Codec.Encoded<typeof BillListFieldsInput>,
  ) => Effect.Effect<ReadonlyArray<ListFieldDescription>, CommonFailure>
  readonly list: (
    input: Schema.Codec.Encoded<typeof ListBillsInput>,
  ) => Effect.Effect<BillPage, QuestionFailure>
  readonly count: (
    input: Schema.Codec.Encoded<typeof CountBillsInput>,
  ) => Effect.Effect<BillCount, QuestionFailure>
  readonly countValues: (
    input: Schema.Codec.Encoded<typeof CountBillValuesInput>,
  ) => Effect.Effect<ReadonlyArray<BillValueCount>, QuestionFailure>
}

export const BillListService = Context.Service<BillListService>("tumaata/BillListService")
