import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import { InsightsService, KpisInput } from "./contract.ts"
import { makeKpiDetail } from "./detail.ts"
import { makeFigureReads, type Overdue } from "./figures.ts"
import { type Answer, type EntityRead, makeGroupReads, type Pair } from "./group.ts"
import { periodDates } from "./period.ts"
import { makeTargets, valueOfFigure } from "./target-store.ts"

type Owner = "AuthorizationDenied" | "PostingRuleNotFound"

/**
 * Turns an owner's denial or missing posting rule into an answer instead of a failure, and keeps the
 * denials so a caller denied by every owner can be told so.
 */
const answerer = (denials: Array<AuthorizationDenied>) => {
  const answer = <A, E>(
    effect: Effect.Effect<A, E>,
  ): Effect.Effect<Answer<A>, Exclude<E, { readonly _tag: Owner }>> =>
    // SAFETY: the `catch` below removes exactly the two tags the return type excludes.
    effect.pipe(
      Effect.map((value): Answer<A> => ({ status: "ok", value })),
      Effect.catch((error) => {
        // SAFETY: every owner failure is a tagged error; the tag is only read.
        const tag = (error as { readonly _tag?: string })._tag

        if (tag === "AuthorizationDenied") {
          // SAFETY: the tag was just checked to be `AuthorizationDenied`.
          denials.push(error as AuthorizationDenied)

          return Effect.succeed<Answer<A>>({ status: "denied", value: null })
        }

        return tag === "PostingRuleNotFound"
          ? Effect.succeed<Answer<A>>({ status: "unavailable", value: null })
          : Effect.fail(error)
      }),
    ) as never

  const pair = <A, E>(read: (current: boolean) => Effect.Effect<A, E>) =>
    Effect.all({ current: answer(read(true)), previous: answer(read(false)) })

  return pair
}

const totalOf = (answer: Answer<Overdue>): Answer<string> =>
  answer.status === "ok" ? { status: "ok", value: answer.value.total } : answer

const totalsOf = (figures: Pair<Overdue>): Pair<string> => ({
  current: totalOf(figures.current),
  previous: totalOf(figures.previous),
})

const amount = (figures: Pair<string>) => ({
  status: figures.current.status,
  value: figures.current.value,
  previous: figures.previous.value,
})

const undeliveredOf = (figures: Pair<{ readonly value: string; readonly orders: number }>) => ({
  status: figures.current.status,
  value: figures.current.value?.value ?? null,
  previous: figures.previous.value?.value ?? null,
  orders: figures.current.value?.orders ?? null,
  previousOrders: figures.previous.value?.orders ?? null,
})

export const makeInsightsService = Effect.gen(function* () {
  const figures = yield* makeFigureReads
  const { versions, statuses, setKpiTarget, listKpiTargets } = yield* makeTargets

  const readEntity = Effect.fn("InsightsService.readEntity")(function* (
    input: Schema.Codec.Encoded<typeof KpisInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(KpisInput)(input)

    const dates = periodDates(decoded.period)

    const scope = {
      principal: decoded.principal,
      tenantId: decoded.tenantId,
      legalEntityId: decoded.legalEntityId,
    }

    // An owner that denies the caller leaves its figure out instead of showing a zero; only a
    // caller denied by every owner is told so.
    const denials: Array<AuthorizationDenied> = []
    const pair = answerer(denials)

    /** The date a balance is read at: this period's last day, or the previous period's. */
    const lastDay = (current: boolean) => (current ? dates.to : dates.previousTo)

    const sales = yield* pair((current) =>
      figures.netSales(scope, {
        from: current ? dates.from : dates.previousFrom,
        to: lastDay(current),
      }),
    )

    const receivable = yield* pair((current) =>
      figures.overdue(scope, "receivable", lastDay(current)),
    )

    const payable = yield* pair((current) => figures.overdue(scope, "payable", lastDay(current)))
    const cash = yield* pair((current) => figures.roleBalance(scope, "cash", lastDay(current)))

    const stock = yield* pair((current) =>
      figures.roleBalance(scope, "inventory", lastDay(current)),
    )

    const toDeliver = yield* pair((current) => figures.undelivered(scope, lastDay(current)))

    // Settlement answers both overdue figures, so it is left out of the count of owners asked.
    const asked = [sales, receivable, cash, toDeliver, stock]

    if (asked.every((figure) => figure.current.status === "denied")) {
      return yield* Effect.fail(denials[0]!)
    }

    const kpis = {
      legalEntityId: decoded.legalEntityId,
      currency: yield* figures.currency(scope),
      period: decoded.period,
      from: dates.from,
      to: dates.to,
      previousPeriod: dates.previousPeriod,
      netSales: amount(sales),
      receivableOverdue: amount(totalsOf(receivable)),
      payableOverdue: amount(totalsOf(payable)),
      cash: amount(cash),
      confirmedUndelivered: undeliveredOf(toDeliver),
      inventoryValue: amount(stock),
    } satisfies EntityRead["kpis"]

    return { kpis, receivable, payable } satisfies EntityRead
  })

  const kpisOf = Effect.fn("InsightsService.kpis")(function* (
    input: Schema.Codec.Encoded<typeof KpisInput>,
  ) {
    const { kpis } = yield* readEntity(input)
    const subject = { tenantId: input.tenantId, legalEntityId: kpis.legalEntityId }

    return { ...kpis, targets: yield* statuses(subject, kpis, valueOfFigure(kpis)) }
  })

  const group = yield* makeGroupReads(readEntity, statuses)

  const kpiDetail = yield* makeKpiDetail(figures, versions)

  return {
    kpis: kpisOf,
    kpiDetail,
    setKpiTarget,
    listKpiTargets,
    ...group,
  } satisfies InsightsService
})

export const InsightsLive = Layer.effect(InsightsService, makeInsightsService)
