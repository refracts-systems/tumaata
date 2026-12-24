import * as Schema from "effect/Schema"

import { CalendarDate, FinancialMajorAmount, Uuid } from "../../../framework/foundation/mod.ts"
import { Principal } from "../../../framework/modules/auth/mod.ts"

const Scope = { principal: Principal, tenantId: Uuid }
const EntityScope = { ...Scope, legalEntityId: Uuid }

const Text = Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(500))
const ObjectCode = Schema.String.check(Schema.isPattern(/^\d{2}-\d{3}-\d{2}$/))

const Rate = Schema.String.check(
  Schema.isPattern(/^\d{1,2}(\.\d{1,4})?$/),
  Schema.makeFilter((rate) => Number(rate) > 0 && Number(rate) <= 50, {
    expected: "a rate above 0 and up to 50 percent",
  }),
)

const ObjectFields = {
  /** The tax object code of the authority, such as `24-104-24`. */
  code: ObjectCode,
  /** The rate counts from this day until the next one of the same code. */
  effectiveFrom: CalendarDate,
  name: Text,
  rate: Rate,
  /** Twice the rate for somebody without a tax number, as for PPh 23. */
  doubledWithoutNumber: Schema.Boolean,
  /** The liability to the tax authority. */
  accountId: Uuid,
}

export const WithholdingObject = Schema.Struct(ObjectFields)

export type WithholdingObject = Schema.Schema.Type<typeof WithholdingObject>

export const ListWithholdingObjectsInput = Schema.Struct(Scope)

export const SetWithholdingObjectInput = Schema.Struct({ ...Scope, ...ObjectFields })

export const Withholding = Schema.Struct({
  id: Uuid,
  legalEntityId: Uuid,
  number: Schema.String,
  billId: Uuid,
  billNumber: Schema.String,
  partyId: Uuid,
  withheldOn: CalendarDate,
  objectCode: Schema.String,
  objectName: Schema.String,
  base: FinancialMajorAmount,
  /** The rate that was used, already doubled where that applied. */
  rate: Schema.String,
  amount: FinancialMajorAmount,
  journalEntryId: Uuid,
  /** Null until Coretax gave the certificate its number. */
  certificateNumber: Schema.NullOr(Schema.String),
  cancelledOn: Schema.NullOr(CalendarDate),
  cancelReason: Schema.NullOr(Schema.String),
})

export type Withholding = Schema.Schema.Type<typeof Withholding>

export const WithholdFromBillInput = Schema.Struct({
  ...Scope,
  /** Chosen by the client, so a repeated request withholds once. */
  withholdingId: Uuid,
  billId: Uuid,
  /** The lines of the bill that are this tax object. */
  lineIds: Schema.Array(Uuid).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(500),
    Schema.makeFilter((ids) => new Set(ids).size === ids.length, { expected: "each line once" }),
  ),
  objectCode: ObjectCode,
  withheldOn: CalendarDate,
  /** Less than the lines without VAT, for example without material; all of them when omitted. */
  base: Schema.optionalKey(FinancialMajorAmount),
})

export const CancelWithholdingInput = Schema.Struct({
  ...Scope,
  withholdingId: Uuid,
  cancelledOn: CalendarDate,
  reason: Text,
})

export const RecordCertificateInput = Schema.Struct({
  ...Scope,
  withholdingId: Uuid,
  certificateNumber: Schema.String.check(Schema.isPattern(/^[A-Z0-9]{5,30}$/)),
})

export const ListWithholdingsInput = Schema.Struct({
  ...EntityScope,
  from: CalendarDate,
  to: CalendarDate,
}).check(
  Schema.makeFilter(({ from, to }) => from <= to, {
    expected: "a period that ends on or after its first day",
  }),
)

/** Service lines of bills in a period from which nothing was withheld; a person judges them. */
export const UnwithheldLine = Schema.Struct({
  billId: Uuid,
  billNumber: Schema.String,
  billDate: CalendarDate,
  partyId: Uuid,
  lineId: Uuid,
  description: Schema.String,
  netAmount: FinancialMajorAmount,
})

export const UnwithheldLines = Schema.Struct({
  lines: Schema.Array(UnwithheldLine),
  /** More documents fall in the period than one answer holds; ask for a shorter one. */
  incomplete: Schema.Boolean,
})

export class WithholdingRefused extends Schema.TaggedError<WithholdingRefused>()(
  "WithholdingRefused",
  {
    tenantId: Uuid,
    billId: Uuid,
    reason: Schema.Literals([
      /** Not a bill of a supplier that was entered here. */
      "not_a_bill",
      "line_unknown",
      "before_the_bill",
      /** The bill was credited, so somebody has to say what the base is now. */
      "base_needed",
      "base_above_lines",
      /** Less than one rupiah. */
      "nothing_to_withhold",
    ]),
  },
) {}

/** No rate is set for the code on that day. */
export class WithholdingObjectUnknown extends Schema.TaggedError<WithholdingObjectUnknown>()(
  "WithholdingObjectUnknown",
  { tenantId: Uuid, code: Schema.String, on: CalendarDate },
) {}

/** Tax was withheld from one of the lines before. */
export class LineAlreadyWithheld extends Schema.TaggedError<LineAlreadyWithheld>()(
  "LineAlreadyWithheld",
  { tenantId: Uuid, billId: Uuid },
) {}

export class WithholdingIdInUse extends Schema.TaggedError<WithholdingIdInUse>()(
  "WithholdingIdInUse",
  { tenantId: Uuid, withholdingId: Uuid },
) {}

export class WithholdingNotFound extends Schema.TaggedError<WithholdingNotFound>()(
  "WithholdingNotFound",
  { tenantId: Uuid, withholdingId: Uuid },
) {}

/** It was cancelled, it has another certificate, or the number is on another withholding. */
export class WithholdingConflict extends Schema.TaggedError<WithholdingConflict>()(
  "WithholdingConflict",
  { tenantId: Uuid, withholdingId: Uuid },
) {}
