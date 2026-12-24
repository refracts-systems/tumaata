import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import { ExchangeRateService, GeneralLedgerService } from "../../accounting/mod.ts"
import { BillingService, type CounterpartyTradeType } from "../../billing/mod.ts"
import { OrgUnitService, PartyService } from "../../party/mod.ts"
import { consolidate, type EntityFigures } from "./consolidation.ts"
import {
  type GroupEntity,
  type GroupKpis,
  GroupKpisInput,
  type GroupStatements,
  GroupStatementsInput,
  type Kpis,
  type CommonFailure,
  type IntercompanyLine,
} from "./contract.ts"
import { eliminate, less } from "./elimination.ts"
import type { Overdue } from "./figures.ts"
import { periodDates } from "./period.ts"
import type { Targets } from "./target-store.ts"

type Principal = Schema.Schema.Type<typeof GroupKpisInput>["principal"]

type Scope = { readonly principal: Principal; readonly tenantId: string }

/** What an owner answered for one figure: its value, or why there is none. */
export type Answer<A> =
  | { readonly status: "ok"; readonly value: A }
  | { readonly status: "denied" | "unavailable"; readonly value: null }

/** A figure now and a period earlier. */
export type Pair<A> = { readonly current: Answer<A>; readonly previous: Answer<A> }

/** The KPIs of a legal entity, with the overdue amounts by party a group read eliminates from. */
export type EntityRead = {
  readonly kpis: Omit<Kpis, "targets">
  readonly receivable: Pair<Overdue>
  readonly payable: Pair<Overdue>
}

const kpiKeys = [
  "netSales",
  "receivableOverdue",
  "payableOverdue",
  "cash",
  "inventoryValue",
  "confirmedUndelivered",
] as const

const statementKeys = [
  "revenue",
  "costOfGoodsSold",
  "grossProfit",
  "expenses",
  "operatingExpenses",
  "netIncome",
  "assets",
  "liabilities",
  "equity",
  "unclosedEarnings",
  "totalLiabilitiesAndEquity",
] as const

/** The figures each kind of intercompany line is eliminated from (ADR-0139 decision 2). */
const eliminatedFrom = {
  trade: ["netSales"],
  overdue: ["receivableOverdue", "payableOverdue"],
} as const

const pick = (kpi: { readonly status: string; readonly value: string | null }) =>
  kpi.status === "ok" ? kpi.value : null

const figuresOf = (kpis: EntityRead["kpis"], previous: boolean) =>
  Object.fromEntries(
    kpiKeys.map((key) => [
      key,
      pick({
        status: kpis[key].status,
        value: previous ? kpis[key].previous : kpis[key].value,
      }),
    ]),
  )

/**
 * Group reads over a unit's legal entities, in the group currency (ADR-0130). Each entity is read
 * with the same owners and capabilities as a single-entity read; an entity that cannot be read or
 * translated is left out of the totals and marked, never counted as zero. What the entities recorded
 * with each other is eliminated beside the totals, never posted (ADR-0139).
 */
export const makeGroupReads = Effect.fn("InsightsService.makeGroupReads")(function* (
  readEntity: (input: {
    readonly principal: Principal
    readonly tenantId: string
    readonly legalEntityId: string
    readonly period: string
  }) => Effect.Effect<EntityRead, CommonFailure>,
  statuses: Targets["statuses"],
) {
  const units = yield* OrgUnitService
  const party = yield* PartyService
  const exchange = yield* ExchangeRateService
  const ledger = yield* GeneralLedgerService
  const billing = yield* BillingService

  /**
   * The rate from an entity's currency to the group's on a day: "1" within one currency. An entity
   * whose rate this caller may not read joins `denied`; it does not fail the whole read.
   */
  const ratesTo =
    (scope: Scope, groupCurrency: string, denied: Set<string>) =>
    (legalEntityId: string, currency: string | null, asOf: string) =>
      currency === null
        ? Effect.succeed<string | null>(null)
        : currency === groupCurrency
          ? Effect.succeed<string | null>("1")
          : exchange
              .find({ ...scope, fromCurrency: currency, toCurrency: groupCurrency, asOf })
              .pipe(
                Effect.map((found) => found?.rate ?? null),
                Effect.catchTag("AuthorizationDenied", () => {
                  denied.add(legalEntityId)

                  return Effect.succeed<string | null>(null)
                }),
              )

  const resolve = (scope: Scope, unitId: string) =>
    Effect.gen(function* () {
      const unit = yield* units.resolve({ ...scope, unitId })

      const refused: Array<AuthorizationDenied> = []

      // Asked per entity, so one the caller may not read is marked and does not fail the whole read.
      const found = yield* Effect.forEach(unit.legalEntityIds, (legalEntityId) =>
        exchange.legalEntityCurrencies({ ...scope, legalEntityIds: [legalEntityId] }).pipe(
          Effect.catchTag("AuthorizationDenied", (denial) => {
            refused.push(denial)

            return Effect.succeed(null)
          }),
        ),
      )

      // Someone who may read none of them is refused instead of shown an empty group.
      if (refused.length > 0 && refused.length === found.length) {
        return yield* Effect.fail(refused[0]!)
      }

      const currencies = new Map(found.flatMap((entry) => [...(entry ?? [])]))
      const unread = unit.legalEntityIds.filter((_id, index) => found[index] === null)

      const names = yield* party
        .findNames({
          ...scope,
          partyIds: [...new Set(unit.parties.map((entry) => entry.partyId))],
          relationshipIds: [],
        })
        .pipe(
          Effect.map((found) => new Map(found.parties.map((entry) => [entry.partyId, entry.name]))),
          Effect.catchTag("AuthorizationDenied", () => Effect.succeed(new Map<string, string>())),
        )

      const nameOf = new Map(
        unit.parties.map((entry) => [entry.legalEntityId, names.get(entry.partyId) ?? null]),
      )

      return { unit, currencies, unread, nameOf }
    })

  /** Cost of goods sold is the account its posting role names; null when the entity has no rule. */
  const goodsSoldOf = (scope: Scope, legalEntityId: string, asOf: string, pnl: PnL) =>
    ledger.roleBalance({ ...scope, legalEntityId, role: "cost_of_goods_sold", asOf }).pipe(
      Effect.map(
        ({ accountId }): string | null =>
          // An account without activity in the period has no row.
          pnl.expenses.rows.find((row) => row.accountId === accountId)?.amount ?? "0.00",
      ),
      Effect.catchTag("PostingRuleNotFound", () => Effect.succeed(null)),
    )

  const toEntity = (
    consolidated: ReturnType<typeof consolidate>["entities"][number],
    name: string | null,
    denied: boolean,
    previousRate: string | null,
    previous: ReturnType<typeof consolidate>["entities"][number] | undefined,
  ): GroupEntity => ({
    legalEntityId: consolidated.legalEntityId,
    name,
    currency: consolidated.currency,
    rate: consolidated.rate,
    previousRate,
    ...statusOf(denied, consolidated),
    figures: { ...consolidated.figures, ...prefixed(previous?.figures) },
    translated: { ...consolidated.translated, ...prefixed(previous?.translated) },
  })

  const prefixed = <T>(figures: Readonly<Record<string, T>> | undefined): Record<string, T> =>
    Object.fromEntries(
      Object.entries(figures ?? {}).map(([key, value]) => [`${key}Previous`, value]),
    )

  /** An entity's KPI figures now and a period earlier, each with its own rate to the group currency. */
  const entityPair = Effect.fn("InsightsService.entityPair")(function* (
    rateOf: ReturnType<typeof ratesTo>,
    legalEntityId: string,
    currency: string | null,
    kpis: EntityRead["kpis"] | null,
    dates: ReturnType<typeof periodDates>,
  ) {
    return {
      current: {
        legalEntityId,
        currency,
        rate: yield* rateOf(legalEntityId, currency, dates.to),
        figures: kpis === null ? {} : figuresOf(kpis, false),
      } satisfies EntityFigures,
      previous: {
        legalEntityId,
        currency,
        rate: yield* rateOf(legalEntityId, currency, dates.previousTo),
        figures: kpis === null ? {} : figuresOf(kpis, true),
      } satisfies EntityFigures,
    }
  })

  /** What each entity sold to and bought from the unit's parties in a period; null when denied. */
  const tradeOf = (
    scope: Scope,
    legalEntityId: string,
    partyIds: ReadonlyArray<string>,
    from: string,
    to: string,
  ) =>
    billing.counterpartyTrade({ ...scope, legalEntityId, partyIds, from, to }).pipe(
      Effect.map((rows): ReadonlyArray<CounterpartyTradeType> | null => rows),
      Effect.catchTag("AuthorizationDenied", () => Effect.succeed(null)),
    )

  /** The intercompany lines of one period, and what they take from each figure (ADR-0139). */
  const intercompanyOf = Effect.fn("InsightsService.intercompanyOf")(function* (
    scope: Scope,
    entities: ReadonlyArray<EntityFigures>,
    reads: ReadonlyArray<EntityRead | null>,
    entityOfParty: ReadonlyMap<string, string>,
    dates: ReturnType<typeof periodDates>,
    previous: boolean,
  ) {
    const trade = yield* Effect.forEach(entities, (entity) =>
      tradeOf(
        scope,
        entity.legalEntityId,
        [...entityOfParty.keys()],
        previous ? dates.previousFrom : dates.from,
        previous ? dates.previousTo : dates.to,
      ),
    )

    /** One side of every entity, keyed by the other legal entity instead of its party. */
    const sides = (amountsOf: (index: number) => Iterable<readonly [string, string]> | null) =>
      entities.map((entity, index) => {
        const amounts = amountsOf(index)

        return {
          legalEntityId: entity.legalEntityId,
          rate: entity.rate,
          amounts:
            amounts === null
              ? null
              : new Map(
                  [...amounts].flatMap(([partyId, value]) => {
                    const other = entityOfParty.get(partyId)

                    return other === undefined ? [] : [[other, value] as const]
                  }),
                ),
        }
      })

    const overdue = (side: "receivable" | "payable") =>
      sides(
        (index) => reads[index]?.[side][previous ? "previous" : "current"].value?.byParty ?? null,
      )

    const compared = {
      trade: eliminate(
        sides((index) => trade[index]?.map((row) => [row.partyId, row.netSales]) ?? null),
        sides((index) => trade[index]?.map((row) => [row.partyId, row.netPurchases]) ?? null),
      ),
      overdue: eliminate(overdue("receivable"), overdue("payable")),
    }

    const kinds = ["trade", "overdue"] as const

    const byFigure = new Map<string, ReturnType<typeof eliminate>>(
      kinds.flatMap((kind) => eliminatedFrom[kind].map((key) => [key, compared[kind]])),
    )

    return {
      lines: kinds.flatMap((kind) =>
        compared[kind].lines.map((line): IntercompanyLine => ({ kind, previous, ...line })),
      ),
      consolidate: (totals: Readonly<Record<string, string>>) =>
        Object.fromEntries(
          Object.entries(totals).map(([key, total]) => [
            key,
            less(total, byFigure.get(key)?.eliminated ?? "0.00"),
          ]),
        ),
      complete: Object.fromEntries(
        kpiKeys.map((key) => [key, byFigure.get(key)?.complete ?? false]),
      ),
    }
  })

  const groupKpis = Effect.fn("InsightsService.groupKpis")(function* (
    input: Schema.Codec.Encoded<typeof GroupKpisInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(GroupKpisInput)(input)
    const scope = { principal: decoded.principal, tenantId: decoded.tenantId }
    const { unit, currencies, unread, nameOf } = yield* resolve(scope, decoded.unitId)
    const dates = periodDates(decoded.period)

    const read = yield* Effect.forEach(unit.legalEntityIds, (legalEntityId) =>
      readEntity({ ...scope, legalEntityId, period: decoded.period }).pipe(
        Effect.map((entity): EntityRead | null => entity),
        // An entity this caller may not read at all is left out and marked.
        Effect.catchTag("AuthorizationDenied", () => Effect.succeed<EntityRead | null>(null)),
      ),
    )

    const denied = new Set([
      ...unread,
      ...unit.legalEntityIds.filter((_id, index) => read[index] === null),
    ])

    const rateOf = ratesTo(scope, unit.currency, denied)

    const pairs = yield* Effect.forEach(unit.legalEntityIds, (legalEntityId, index) =>
      entityPair(
        rateOf,
        legalEntityId,
        currencies.get(legalEntityId) ?? null,
        read[index]?.kpis ?? null,
        dates,
      ),
    )

    const current = pairs.map((pair) => pair.current)
    const previous = pairs.map((pair) => pair.previous)

    const now = consolidate(current, kpiKeys)
    const before = consolidate(previous, kpiKeys)

    const entityOfParty = new Map(
      unit.parties.map(({ partyId, legalEntityId }) => [partyId, legalEntityId]),
    )

    const intercompany = yield* intercompanyOf(scope, current, read, entityOfParty, dates, false)
    const earlier = yield* intercompanyOf(scope, previous, read, entityOfParty, dates, true)

    const consolidated = intercompany.consolidate(now.totals)

    return {
      unitId: decoded.unitId,
      period: decoded.period,
      from: dates.from,
      to: dates.to,
      previousPeriod: dates.previousPeriod,
      groupCurrency: unit.currency,
      entities: now.entities.map((entity, index) =>
        toEntity(
          entity,
          nameOf.get(entity.legalEntityId) ?? null,
          denied.has(entity.legalEntityId),
          before.entities[index]!.rate,
          before.entities[index],
        ),
      ),
      totals: { ...now.totals, ...prefixed(before.totals) },
      complete: { ...now.complete, ...prefixed(before.complete) },
      consolidated: {
        ...consolidated,
        ...prefixed(earlier.consolidate(before.totals)),
      },
      intercompanyEliminated: { ...intercompany.complete, ...prefixed(earlier.complete) },
      intercompany: [...intercompany.lines, ...earlier.lines],
      targets: yield* statuses(
        { tenantId: scope.tenantId, unitId: decoded.unitId },
        { period: decoded.period, to: dates.to, currency: unit.currency },
        (kpi) => (now.complete[kpi] === true ? (consolidated[kpi] ?? null) : null),
      ),
    } satisfies GroupKpis
  })

  const groupStatements = Effect.fn("InsightsService.groupStatements")(function* (
    input: Schema.Codec.Encoded<typeof GroupStatementsInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(GroupStatementsInput)(input)
    const scope = { principal: decoded.principal, tenantId: decoded.tenantId }
    const { unit, currencies, unread, nameOf } = yield* resolve(scope, decoded.unitId)

    const entities: Array<EntityFigures> = []
    const denied = new Set(unread)
    const rateOf = ratesTo(scope, unit.currency, denied)

    for (const legalEntityId of unit.legalEntityIds) {
      const currency = currencies.get(legalEntityId) ?? null

      const statements = yield* Effect.all({
        pnl: ledger.profitAndLoss({ ...scope, legalEntityId, from: decoded.from, to: decoded.to }),
        sheet: ledger.balanceSheet({ ...scope, legalEntityId, asOf: decoded.to }),
      }).pipe(
        Effect.flatMap(({ pnl, sheet }) =>
          goodsSoldOf(scope, legalEntityId, decoded.to, pnl).pipe(
            Effect.map((goodsSold): Statements | null => ({ pnl, sheet, goodsSold })),
          ),
        ),
        Effect.catchTag("AuthorizationDenied", () => Effect.succeed(null)),
      )

      if (statements === null) denied.add(legalEntityId)

      entities.push({
        legalEntityId,
        currency,
        rate: yield* rateOf(legalEntityId, currency, decoded.to),
        figures:
          statements === null
            ? {}
            : {
                ...marginOf(statements),
                revenue: statements.pnl.revenue.total,
                expenses: statements.pnl.expenses.total,
                netIncome: statements.pnl.netIncome,
                assets: statements.sheet.assets.total,
                liabilities: statements.sheet.liabilities.total,
                equity: statements.sheet.equity.total,
                unclosedEarnings: statements.sheet.unclosedEarnings,
                totalLiabilitiesAndEquity: statements.sheet.totalLiabilitiesAndEquity,
              },
      })
    }

    const result = consolidate(entities, statementKeys)

    return {
      unitId: decoded.unitId,
      from: decoded.from,
      to: decoded.to,
      groupCurrency: unit.currency,
      entities: result.entities.map((entity) =>
        toEntity(
          entity,
          nameOf.get(entity.legalEntityId) ?? null,
          denied.has(entity.legalEntityId),
          entity.rate,
          undefined,
        ),
      ),
      totals: result.totals,
      complete: result.complete,
      intercompanyEliminated: false,
    } satisfies GroupStatements
  })

  return { groupKpis, groupStatements }
})

type PnL = Effect.Success<ReturnType<GeneralLedgerService["profitAndLoss"]>>

type Sheet = Effect.Success<ReturnType<GeneralLedgerService["balanceSheet"]>>

type Statements = {
  readonly pnl: PnL
  readonly sheet: Sheet
  readonly goodsSold: string | null
}

const marginOf = ({ pnl, goodsSold }: Statements) => ({
  costOfGoodsSold: goodsSold,
  grossProfit: goodsSold === null ? null : less(pnl.revenue.total, goodsSold),
  operatingExpenses: goodsSold === null ? null : less(pnl.expenses.total, goodsSold),
})

/** Whether an entity could be read and translated; a missing rate or currency is not zero. */
const statusOf = (
  denied: boolean,
  entity: { readonly currency: string | null; readonly rate: string | null },
): Pick<GroupEntity, "status" | "reason"> => {
  if (denied) return { status: "denied", reason: "denied" }

  if (entity.currency === null) return { status: "unavailable", reason: "currency_missing" }

  return entity.rate === null
    ? { status: "unavailable", reason: "rate_missing" }
    : { status: "ok", reason: null }
}
