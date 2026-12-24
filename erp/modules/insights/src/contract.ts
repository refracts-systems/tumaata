import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  type DatabaseFailure,
  FinancialMajorAmount,
  SignedAmount,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import type { OrgUnitNotFound } from "../../party/mod.ts"
import type { KpiTargetVersionConflict } from "./errors.ts"

/** A calendar month, `YYYY-MM`. */
export const Period = Schema.String.check(Schema.isPattern(/^\d{4}-(0[1-9]|1[0-2])$/))

export const KpisInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  legalEntityId: Uuid,
  period: Period,
})

/**
 * `ok` carries the figures. `denied` means the caller may not read the owner that holds the figure,
 * and `unavailable` that the legal entity has no data to compute it from (for example no cash
 * posting rule); neither is shown as zero.
 */
export const KpiStatus = Schema.Literals(["ok", "denied", "unavailable"])

export const KpiNames = [
  "netSales",
  "receivableOverdue",
  "payableOverdue",
  "cash",
  "confirmedUndelivered",
  "inventoryValue",
] as const

export const KpiName = Schema.Literals(KpiNames)

export type KpiName = Schema.Schema.Type<typeof KpiName>

/** Whether a figure should reach its target or stay under it. */
export const KpiTargetDirection = Schema.Literals(["at_least", "at_most"])

const Currency = Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/))

const TolerancePercent = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 50 }))

const TargetTerms = {
  kpi: KpiName,
  fromPeriod: Period,
  /** The last month; null until another version says otherwise. */
  toPeriod: Schema.NullOr(Period),
  /** Null takes the target of these months away. */
  amount: Schema.NullOr(FinancialMajorAmount),
  /** The base currency of the legal entity, or the currency of the group. */
  currency: Currency,
  direction: KpiTargetDirection,
  /** A miss by no more than this part of the target counts as near. */
  tolerancePercent: TolerancePercent,
  reason: Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(500)),
}

/** One version of a target. The latest version that covers a month applies to it (INS-TARGET-1). */
export const KpiTarget = Schema.Struct({
  id: Uuid,
  version: Schema.Int,
  ...TargetTerms,
  setBy: Schema.String,
  setAt: Schema.String,
  /** It was set after its first month was over, so it changed what that month is held against. */
  corrects: Schema.Boolean,
})

export type KpiTarget = Schema.Schema.Type<typeof KpiTarget>

/** The target of a month beside the figure of that month. */
export const KpiTargetStatus = Schema.Struct({
  amount: FinancialMajorAmount,
  currency: Currency,
  direction: KpiTargetDirection,
  tolerancePercent: TolerancePercent,
  version: Schema.Int,
  /** `unknown` when the figure is missing, incomplete, or in another currency. */
  result: Schema.Literals(["met", "near", "missed", "unknown"]),
  /** The figure less the target; null when unknown. */
  difference: Schema.NullOr(SignedAmount),
  /** Whether the month is over. Before that the result only says where the figure stands today. */
  final: Schema.Boolean,
})

export type KpiTargetStatus = Schema.Schema.Type<typeof KpiTargetStatus>

/** Null for a figure without a target, or one the caller may not read. It never means a miss. */
export const KpiTargets = Schema.Struct({
  netSales: Schema.NullOr(KpiTargetStatus),
  receivableOverdue: Schema.NullOr(KpiTargetStatus),
  payableOverdue: Schema.NullOr(KpiTargetStatus),
  cash: Schema.NullOr(KpiTargetStatus),
  confirmedUndelivered: Schema.NullOr(KpiTargetStatus),
  inventoryValue: Schema.NullOr(KpiTargetStatus),
})

export type KpiTargets = Schema.Schema.Type<typeof KpiTargets>

const TargetSubjectFields = {
  principal: Principal,
  tenantId: Uuid,
  legalEntityId: Schema.optionalKey(Uuid),
  unitId: Schema.optionalKey(Uuid),
}

type Subject = { readonly legalEntityId?: string; readonly unitId?: string }

/** Exactly one of them (ADR-0130 decision 6). */
const oneSubject = <T extends Subject>() =>
  Schema.makeFilter<T>(
    (input) => (input.legalEntityId === undefined) !== (input.unitId === undefined),
    {
      expected: "exactly one of legalEntityId and unitId",
    },
  )

const TargetTermsStruct = Schema.Struct(TargetTerms)

const orderedPeriods = <
  T extends Pick<typeof TargetTermsStruct.Type, "fromPeriod" | "toPeriod">,
>() =>
  Schema.makeFilter<T>(({ fromPeriod, toPeriod }) => toPeriod === null || toPeriod >= fromPeriod, {
    expected: "a last month on or after the first",
  })

export const SetKpiTargetInput = Schema.Struct({
  ...TargetSubjectFields,
  ...TargetTerms,
  /** The latest version of this figure that was seen; 0 when there was none. */
  expectedVersion: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
}).check(oneSubject(), orderedPeriods())

export const ListKpiTargetsInput = Schema.Struct(TargetSubjectFields).check(oneSubject())

/** One amount for the period and the same amount for the previous period. */
export const Kpi = Schema.Struct({
  status: KpiStatus,
  value: Schema.NullOr(SignedAmount),
  previous: Schema.NullOr(SignedAmount),
})

/** Orders with something still to deliver, and what that is worth, now and a period earlier. */
export const UndeliveredKpi = Schema.Struct({
  status: KpiStatus,
  value: Schema.NullOr(SignedAmount),
  previous: Schema.NullOr(SignedAmount),
  orders: Schema.NullOr(Schema.Int),
  previousOrders: Schema.NullOr(Schema.Int),
})

/**
 * Six figures of one legal entity for a calendar month, each beside the previous month. Flow figures
 * (net sales) cover the month; balance figures are as of its last day.
 *
 * - `netSales`: customer invoices less credit notes dated in the month, before tax.
 * - `receivableOverdue` and `payableOverdue`: open items past their due date on the last day, by the
 *   payment terms of Settlement (credit notes and unallocated payments are not netted off).
 * - `cash`: the ledger balance of the cash posting role on the last day.
 * - `confirmedUndelivered`: confirmed orders with undelivered quantity at order prices; an order
 *   cancelled since the date is not counted, so the previous figure can understate.
 * - `inventoryValue`: the ledger balance of the inventory posting role on the last day.
 */
export const Kpis = Schema.Struct({
  legalEntityId: Uuid,
  /** The entity's base currency; null when it has none configured or the caller may not read it. */
  currency: Schema.NullOr(Schema.String),
  period: Period,
  from: CalendarDate,
  to: CalendarDate,
  previousPeriod: Period,
  netSales: Kpi,
  receivableOverdue: Kpi,
  payableOverdue: Kpi,
  cash: Kpi,
  confirmedUndelivered: UndeliveredKpi,
  inventoryValue: Kpi,
  targets: KpiTargets,
})

export type Kpis = Schema.Schema.Type<typeof Kpis>

export const KpiDetailInput = Schema.Struct({ ...KpisInput.fields, kpi: KpiName })

/** A document behind a KPI, with the part of it that the figure counts. */
export const KpiDocument = Schema.Struct({
  /** The document type name that `POST /documents/references` also takes. */
  type: Schema.String,
  id: Uuid,
  number: Schema.NullOr(Schema.String),
  partyId: Schema.NullOr(Uuid),
  /** Null when the caller may not read Party. */
  partyName: Schema.NullOr(Schema.String),
  /** The day it was invoiced, was due, or was confirmed. */
  date: Schema.NullOr(CalendarDate),
  daysOverdue: Schema.NullOr(Schema.Int),
  amount: SignedAmount,
})

export type KpiDocument = Schema.Schema.Type<typeof KpiDocument>

/**
 * One KPI in more depth: its value in the last six months, oldest first, and the five largest
 * documents behind this month's figure. Amounts count as in `Kpis`: an invoice before tax, what is
 * still open of an overdue document, what is still to deliver of an order. Credit notes lower
 * `netSales` but are not listed. `documents` is null for a ledger balance (cash, inventory value),
 * which no single document makes up. A caller its owner denies gets the denial, not this shape.
 */
export const KpiDetail = Schema.Struct({
  legalEntityId: Uuid,
  kpi: KpiName,
  period: Period,
  currency: Schema.NullOr(Schema.String),
  status: Schema.Literals(["ok", "unavailable"]),
  trend: Schema.Array(
    Schema.Struct({
      period: Period,
      value: Schema.NullOr(SignedAmount),
      /** What applied to that month, by the versions as they are now. */
      target: Schema.NullOr(FinancialMajorAmount),
    }),
  ),
  /** Every version of the target of this figure, the latest first. */
  targets: Schema.Array(KpiTarget),
  documents: Schema.NullOr(Schema.Array(KpiDocument)),
})

export type KpiDetail = Schema.Schema.Type<typeof KpiDetail>

export type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

/** Figures joined from the modules that own the data. Insights owns only their targets. */
export interface InsightsService {
  readonly kpis: (
    input: Schema.Codec.Encoded<typeof KpisInput>,
  ) => Effect.Effect<Kpis, CommonFailure>
  /** The six-month trend and the largest documents of one KPI. */
  readonly kpiDetail: (
    input: Schema.Codec.Encoded<typeof KpiDetailInput>,
  ) => Effect.Effect<KpiDetail, CommonFailure>
  /** Sets what a figure should reach from a month on, as a new version (INS-TARGET-1). */
  readonly setKpiTarget: (
    input: Schema.Codec.Encoded<typeof SetKpiTargetInput>,
  ) => Effect.Effect<KpiTarget, KpiTargetVersionConflict | OrgUnitNotFound | CommonFailure>
  /** Every version of every target of a legal entity or unit, for who sets them. */
  readonly listKpiTargets: (
    input: Schema.Codec.Encoded<typeof ListKpiTargetsInput>,
  ) => Effect.Effect<ReadonlyArray<KpiTarget>, OrgUnitNotFound | CommonFailure>
  /** The KPIs of a unit's legal entities in the group currency, with per-entity lines. */
  readonly groupKpis: (
    input: Schema.Codec.Encoded<typeof GroupKpisInput>,
  ) => Effect.Effect<GroupKpis, OrgUnitNotFound | CommonFailure>
  /** Profit and loss and balance sheet totals of a unit's legal entities in the group currency. */
  readonly groupStatements: (
    input: Schema.Codec.Encoded<typeof GroupStatementsInput>,
  ) => Effect.Effect<GroupStatements, OrgUnitNotFound | CommonFailure>
}

export const InsightsService = Context.Service<InsightsService>("tumaata/InsightsService")

const Amounts = Schema.Record(Schema.String, Schema.NullOr(SignedAmount))

/** One legal entity of a group read: its figures, the rate they were translated at, and why not. */
export const GroupEntity = Schema.Struct({
  legalEntityId: Uuid,
  /** Null when the caller may not read Party. */
  name: Schema.NullOr(Schema.String),
  /** The entity's base currency; null when accounting is not configured for it. */
  currency: Schema.NullOr(Schema.String),
  /** The rate at the end of the period (or the as-of day); null when none was entered. */
  rate: Schema.NullOr(Schema.String),
  /** The rate a period earlier, for the previous figures; the same as `rate` for statements. */
  previousRate: Schema.NullOr(Schema.String),
  status: Schema.Literals(["ok", "denied", "unavailable"]),
  /** Why the status is not `ok`: no permission for its figures or its rate, no base
   * currency, or no rate for the day. */
  reason: Schema.NullOr(Schema.Literals(["denied", "currency_missing", "rate_missing"])),
  /** The figures in the entity's own currency; null where its owner gave none. */
  figures: Amounts,
  /** The same figures in the group currency. */
  translated: Amounts,
})

export type GroupEntity = Schema.Schema.Type<typeof GroupEntity>

const GroupTotals = {
  groupCurrency: Schema.String,
  entities: Schema.Array(GroupEntity),
  /** The group total of each figure, from the entities that gave it. */
  totals: Schema.Record(Schema.String, SignedAmount),
  /** Per figure, whether every entity contributed; false means the total leaves some out. */
  complete: Schema.Record(Schema.String, Schema.Boolean),
}

/**
 * What two legal entities of a unit recorded with each other, in the group currency (ADR-0139).
 * `trade` compares the seller's net sales with the buyer's net purchases and is eliminated from
 * `netSales`; `overdue` compares the seller's overdue receivable with the buyer's overdue payable and
 * is eliminated from both. The smaller side is eliminated. Each side ages by its own payment terms,
 * so an `overdue` difference can be only a matter of due dates; a difference can also come from
 * rates, because no translation adjustment exists.
 */
export const IntercompanyLine = Schema.Struct({
  kind: Schema.Literals(["trade", "overdue"]),
  /** Whether the line belongs to the previous month's figures. */
  previous: Schema.Boolean,
  sellerId: Uuid,
  buyerId: Uuid,
  /** Null when the side could not be read or translated; nothing is eliminated then. */
  sellerAmount: Schema.NullOr(SignedAmount),
  buyerAmount: Schema.NullOr(SignedAmount),
  eliminated: SignedAmount,
  /** The seller's amount less the buyer's. */
  difference: Schema.NullOr(SignedAmount),
})

export type IntercompanyLine = Schema.Schema.Type<typeof IntercompanyLine>

export const GroupKpisInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  unitId: Uuid,
  period: Period,
})

/**
 * The six KPIs of every legal entity at or under a unit, in the group currency. Figure keys are
 * those of \`Kpis\`; the previous month's are the same key with \`Previous\` added.
 */
export const GroupKpis = Schema.Struct({
  unitId: Uuid,
  period: Period,
  from: CalendarDate,
  to: CalendarDate,
  previousPeriod: Period,
  ...GroupTotals,
  /** `totals` less what was eliminated; `totals` stays the combined figure before elimination. */
  consolidated: Schema.Record(Schema.String, SignedAmount),
  /**
   * Per figure, whether intercompany amounts are eliminated from `consolidated` for every pair of
   * entities. False for a figure that is never eliminated (cash, inventory value, undelivered
   * orders) and when an entity could not be read or translated.
   */
  intercompanyEliminated: Schema.Record(Schema.String, Schema.Boolean),
  intercompany: Schema.Array(IntercompanyLine),
  /**
   * The unit's own targets beside `consolidated`, never a sum of its entities' targets. Unknown while a
   * figure leaves an entity out.
   */
  targets: KpiTargets,
})

export type GroupKpis = Schema.Schema.Type<typeof GroupKpis>

export const GroupStatementsInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  unitId: Uuid,
  from: CalendarDate,
  to: CalendarDate,
})

/**
 * Profit and loss over \`from\` to \`to\` and the balance sheet at \`to\`, as section totals per entity
 * and in the group currency: revenue, costOfGoodsSold, grossProfit, expenses, operatingExpenses,
 * netIncome, assets, liabilities, equity, unclosedEarnings, and totalLiabilitiesAndEquity.
 * `costOfGoodsSold` is the account of that posting role; it, `grossProfit`, and
 * `operatingExpenses` (every other expense) are null for an entity without the role.
 */
export const GroupStatements = Schema.Struct({
  unitId: Uuid,
  from: CalendarDate,
  to: CalendarDate,
  ...GroupTotals,
  /** Not eliminated until Accounting marks intercompany roles (ADR-0139 decision 2). */
  intercompanyEliminated: Schema.Literal(false),
})

export type GroupStatements = Schema.Schema.Type<typeof GroupStatements>
