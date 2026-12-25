import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  type DatabaseFailure,
  FinancialMajorAmount,
  InstantString,
  Uuid,
} from "../../../framework/foundation/mod.ts"
import { Principal } from "../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../framework/modules/authorization/mod.ts"
import { coretaxUnits } from "./coretax-units.ts"

const Scope = { principal: Principal, tenantId: Uuid }
const EntityScope = { ...Scope, legalEntityId: Uuid }

/** 04 has a tax base of 11/12 of the price; 01 is a luxury good at the full price. */
export const TransactionCode = Schema.Literals(["01", "04"])

export type TransactionCode = Schema.Schema.Type<typeof TransactionCode>

/** Why an invoice cannot be in a file yet, or is not for this file at all. */
export const TaxInvoiceProblem = Schema.Literals([
  "from-previous-system",
  "advance-received",
  "credited",
  "delivered-in-another-month",
  "untaxed-line",
  "rate-not-supported",
  "mixed-rates",
  "tax-differs",
  "line-without-product",
  "unit-without-code",
  "buyer-without-tax-number",
  "buyer-place-missing",
  "buyer-place-unclear",
  "buyer-address-missing",
  "seller-place-not-valid",
])

export type TaxInvoiceProblem = Schema.Schema.Type<typeof TaxInvoiceProblem>

export const TaxInvoiceStatus = Schema.Literals(["exported", "numbered", "rejected", "cancelled"])

export const TaxInvoiceCandidate = Schema.Struct({
  invoiceId: Uuid,
  number: Schema.String,
  date: CalendarDate,
  partyId: Uuid,
  buyerName: Schema.String,
  taxBase: FinancialMajorAmount,
  tax: FinancialMajorAmount,
  transactionCode: Schema.NullOr(TransactionCode),
  problems: Schema.Array(TaxInvoiceProblem),
})

export const TaxInvoiceProposal = Schema.Struct({
  legalEntityId: Uuid,
  candidates: Schema.Array(TaxInvoiceCandidate),
  /** More invoices fall in the period than one answer holds; ask for a shorter one. */
  incomplete: Schema.Boolean,
})

export const TaxInvoice = Schema.Struct({
  id: Uuid,
  batchId: Uuid,
  legalEntityId: Uuid,
  invoiceId: Uuid,
  invoiceNumber: Schema.String,
  invoiceDate: CalendarDate,
  transactionCode: TransactionCode,
  taxBase: FinancialMajorAmount,
  taxAmount: FinancialMajorAmount,
  /** Exported waits for Coretax. A rejected or cancelled one makes room for another. */
  status: TaxInvoiceStatus,
  authorityNumber: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
  resolvedBy: Schema.NullOr(Schema.String),
  resolvedAt: Schema.NullOr(InstantString),
})

export type TaxInvoice = Schema.Schema.Type<typeof TaxInvoice>

export const TaxInvoiceBatch = Schema.Struct({
  batchId: Uuid,
  legalEntityId: Uuid,
  createdBy: Schema.String,
  createdAt: InstantString,
  taxInvoices: Schema.Array(TaxInvoice),
  /** The file to import into Coretax. */
  xml: Schema.String,
})

export type TaxInvoiceBatch = Schema.Schema.Type<typeof TaxInvoiceBatch>

const Period = { from: CalendarDate, to: CalendarDate }

const forwards = Schema.makeFilter(
  ({ from, to }: { readonly from: string; readonly to: string }) => from <= to,
  { expected: "a period that ends on or after its first day" },
)

export const ProposeTaxInvoicesInput = Schema.Struct({
  ...EntityScope,
  ...Period,
  sellerPlaceId: Uuid,
}).check(forwards)

export const ExportTaxInvoicesInput = Schema.Struct({
  ...EntityScope,
  /** Chosen by the client, so a repeated request makes one file. */
  batchId: Uuid,
  /** Our place of business that delivered. */
  sellerPlaceId: Uuid,
  invoices: Schema.Array(
    Schema.Struct({
      invoiceId: Uuid,
      /** Which place of the buyer received, when it has several. */
      buyerPlaceId: Schema.optionalKey(Uuid),
    }),
  ).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(500),
    Schema.makeFilter(
      (rows) => new Set(rows.map(({ invoiceId }) => invoiceId)).size === rows.length,
      { expected: "each invoice once" },
    ),
  ),
})

export const GetTaxInvoiceBatchInput = Schema.Struct({ ...Scope, batchId: Uuid })

export const ListTaxInvoicesInput = Schema.Struct({
  ...EntityScope,
  ...Period,
  status: Schema.optionalKey(TaxInvoiceStatus),
}).check(forwards)

const Reason = Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(500))

/** What Coretax answered, or what somebody did there later. */
export const TaxInvoiceOutcome = Schema.Union([
  Schema.Struct({
    taxInvoiceId: Uuid,
    outcome: Schema.Literal("numbered"),
    authorityNumber: Schema.String.check(Schema.isPattern(/^\d{17}$/)),
  }),
  Schema.Struct({
    taxInvoiceId: Uuid,
    outcome: Schema.Literals(["rejected", "cancelled"]),
    reason: Reason,
  }),
])

export type TaxInvoiceOutcome = Schema.Schema.Type<typeof TaxInvoiceOutcome>

export const RecordTaxInvoiceOutcomesInput = Schema.Struct({
  ...EntityScope,
  outcomes: Schema.Array(TaxInvoiceOutcome).check(Schema.isMinLength(1), Schema.isMaxLength(500)),
})

const Unit = Schema.String.check(Schema.isPattern(/^[A-Z][A-Z0-9_-]*$/))

const CoretaxUnitCode = Schema.String.check(
  Schema.makeFilter((code) => coretaxUnits.has(code), { expected: "a unit code of Coretax" }),
)

export const UnitCode = Schema.Struct({
  unit: Unit,
  code: CoretaxUnitCode,
  name: Schema.String,
  /** Set by the tenant, and not from the built-in list. */
  own: Schema.Boolean,
})

export type UnitCode = Schema.Schema.Type<typeof UnitCode>

export const ListUnitCodesInput = Schema.Struct(Scope)

export const SetUnitCodeInput = Schema.Struct({ ...Scope, unit: Unit, code: CoretaxUnitCode })

/** The invoices that stopped a file, each with its reasons. Nothing was stored. */
export class TaxInvoicesNotReady extends Schema.TaggedError<TaxInvoicesNotReady>()(
  "TaxInvoicesNotReady",
  {
    invoices: Schema.Array(
      Schema.Struct({ invoiceId: Uuid, problems: Schema.Array(TaxInvoiceProblem) }),
    ),
  },
) {}

/** The invoice is in an earlier file, and Coretax neither refused nor cancelled it. */
export class TaxInvoiceAlreadyExported extends Schema.TaggedError<TaxInvoiceAlreadyExported>()(
  "TaxInvoiceAlreadyExported",
  { tenantId: Uuid },
) {}

export class TaxInvoiceBatchIdInUse extends Schema.TaggedError<TaxInvoiceBatchIdInUse>()(
  "TaxInvoiceBatchIdInUse",
  { tenantId: Uuid, batchId: Uuid },
) {}

export class TaxInvoiceNotFound extends Schema.TaggedError<TaxInvoiceNotFound>()(
  "TaxInvoiceNotFound",
  { tenantId: Uuid, id: Uuid },
) {}

/** The tax invoice is not in a state that can become this, or the number is not its own. */
export class TaxInvoiceOutcomeRefused extends Schema.TaggedError<TaxInvoiceOutcomeRefused>()(
  "TaxInvoiceOutcomeRefused",
  { tenantId: Uuid, taxInvoiceId: Uuid },
) {}

/** The legal entity keeps its books in another currency than the rupiah, or in none yet. */
export class RupiahRequired extends Schema.TaggedError<RupiahRequired>()("RupiahRequired", {
  tenantId: Uuid,
  legalEntityId: Uuid,
}) {}

export type TaxInvoiceCommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

/** Units of measure as Coretax names them. */
export interface UnitCodeService {
  readonly list: (
    input: Schema.Codec.Encoded<typeof ListUnitCodesInput>,
  ) => Effect.Effect<ReadonlyArray<UnitCode>, TaxInvoiceCommonFailure>
  readonly set: (
    input: Schema.Codec.Encoded<typeof SetUnitCodeInput>,
  ) => Effect.Effect<UnitCode, TaxInvoiceCommonFailure>
}

export const UnitCodeService = Context.Service<UnitCodeService>("tumaata/IndonesianUnitCodeService")
