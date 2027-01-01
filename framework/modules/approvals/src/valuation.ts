import * as Context from "effect/Context"
import * as Effect from "effect/Effect"

import { type DatabaseFailure, omitUndefined } from "../../../foundation/mod.ts"
import { normalize } from "./amounts.ts"
import { ApprovalRateMissing } from "./errors.ts"
import { covers, meetsTests, type Facts, type StepCondition } from "./measures.ts"

/** An amount in another currency, with the rate that turned it into that. */
export type ConvertedAmount = {
  readonly amount: string
  readonly rate: string
  readonly rateDate: string
}

/**
 * What a limit needs to know about currencies (ADR-0302). The composition root answers, because this module
 * knows neither the books nor the rates. Without it no base currency is known, and nothing is converted.
 */
export type ApprovalCurrencies = {
  /** The base currency of every legal entity that has one. */
  readonly baseCurrencies: (
    tenantId: string,
  ) => Effect.Effect<ReadonlyMap<string, string>, DatabaseFailure>
  /** With the latest rate on or before a day, today of the legal entity by default; null without a rate. */
  readonly convert: (input: {
    readonly tenantId: string
    readonly legalEntityId: string | null
    readonly amount: string
    readonly fromCurrency: string
    readonly toCurrency: string
    readonly asOf?: string
  }) => Effect.Effect<ConvertedAmount | null, DatabaseFailure>
}

export const ApprovalCurrencies = Context.Reference<ApprovalCurrencies>(
  "tumaata/ApprovalCurrencies",
  {
    defaultValue: () => ({
      baseCurrencies: () => Effect.succeed(new Map()),
      convert: () => Effect.succeed(null),
    }),
  },
)

type Step = StepCondition & { readonly currency: string | null }

/** What a document says; a null currency is the base currency of its legal entity. */
type Document = Facts & { readonly legalEntityId: string | null; readonly currency: string | null }

/** The amount as it is compared with the limits, and what it was before when that is something else. */
export type ValuedAmount = {
  readonly amount: string
  /** Null where the document names none and none is known. */
  readonly currency: string | null
  readonly converted: (ConvertedAmount & { readonly currency: string }) | null
}

const hasLimit = (step: Step): boolean => step.above !== null

/** Compares documents of one tenant with limits; the number of a foreign amount is never compared. */
export const makeValuation = Effect.fnUntraced(function* (
  currencies: ApprovalCurrencies,
  tenantId: string,
) {
  const baseCurrencies = yield* Effect.cached(currencies.baseCurrencies(tenantId))

  /** What the document is in, and what these steps, which are one table, want it in. */
  const currenciesOf = Effect.fnUntraced(function* (
    steps: ReadonlyArray<Step>,
    { currency, legalEntityId }: Document,
  ) {
    const limit = steps.find(hasLimit)

    if (currency !== null && (limit === undefined || limit.currency === currency)) {
      return { fromCurrency: currency, toCurrency: currency }
    }

    const base = (yield* baseCurrencies).get(legalEntityId?.toLowerCase() ?? "") ?? null
    const fromCurrency = currency ?? base

    return {
      fromCurrency,
      toCurrency: limit === undefined ? fromCurrency : (limit.currency ?? base),
    }
  })

  /** The amount in the currency of these steps. */
  const valued = Effect.fnUntraced(function* (
    steps: ReadonlyArray<Step>,
    document: Document,
    asOf?: string,
  ) {
    const amount = normalize(document.amount)
    const { fromCurrency, toCurrency } = yield* currenciesOf(steps, document)

    // Without books behind the document, its number can only mean the currency of the limits.
    if (fromCurrency === null || fromCurrency === toCurrency) {
      return { amount, currency: toCurrency, converted: null } satisfies ValuedAmount
    }

    const { legalEntityId } = document
    const question = { tenantId, legalEntityId, amount, fromCurrency, ...omitUndefined({ asOf }) }

    const found =
      toCurrency === null ? null : yield* currencies.convert({ ...question, toCurrency })

    if (found === null) {
      return yield* Effect.fail(new ApprovalRateMissing({ tenantId, fromCurrency, toCurrency }))
    }

    return {
      amount: found.amount,
      currency: toCurrency,
      converted: { ...found, amount, currency: fromCurrency },
    } satisfies ValuedAmount
  })

  /** The steps that cover a document, with its amount in their currency. */
  const match = Effect.fnUntraced(function* <PolicyStep extends Step>(
    steps: ReadonlyArray<PolicyStep>,
    document: Document,
    asOf?: string,
  ) {
    const value = yield* valued(steps, document, asOf)
    const facts = { amount: value.amount, measures: document.measures }

    return { value, covering: steps.filter((step) => covers(step, facts)) }
  })

  /** Whether any step covers a document; a rate is needed only where the amount decides. */
  const isCovered = Effect.fnUntraced(function* (steps: ReadonlyArray<Step>, document: Document) {
    const open = steps.filter((step) => meetsTests(step, document.measures))

    if (open.length === 0) return false

    if (open.some((step) => !hasLimit(step))) return true

    return (yield* match(open, document)).covering.length > 0
  })

  return { match, isCovered }
})
