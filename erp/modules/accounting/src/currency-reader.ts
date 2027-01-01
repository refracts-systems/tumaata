import { and, desc, eq, lte } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import {
  exchangeRates,
  legalEntityAccountingConfigurations,
} from "../../../../db/schema/accounting.ts"
import {
  Database,
  type DatabaseFailure,
  type DatabaseService,
} from "../../../../framework/foundation/mod.ts"

type RateOfDay = { readonly rateDate: string; readonly rate: string }

type RateQuestion = {
  readonly tenantId: string
  readonly fromCurrency: string
  readonly toCurrency: string
  readonly asOf: string
}

/** The latest rate on or before a day, or null when none was entered. */
export const latestRate = (
  database: DatabaseService,
  { tenantId, fromCurrency, toCurrency, asOf }: RateQuestion,
): Effect.Effect<RateOfDay | null, DatabaseFailure> =>
  database
    .query(
      (db) =>
        db
          .select({ rateDate: exchangeRates.rateDate, rate: exchangeRates.rate })
          .from(exchangeRates)
          .where(
            and(
              eq(exchangeRates.tenantId, tenantId),
              eq(exchangeRates.fromCurrency, fromCurrency),
              eq(exchangeRates.toCurrency, toCurrency),
              lte(exchangeRates.rateDate, asOf),
            ),
          )
          .orderBy(desc(exchangeRates.rateDate))
          .limit(1),
      "accounting.exchange_rate.find",
    )
    .pipe(
      Effect.map(([row]) =>
        row === undefined
          ? null
          : {
              rateDate: row.rateDate,
              // The column keeps ten decimals; the text drops trailing zeros for the contract.
              rate: row.rate.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, ""),
            },
      ),
    )

/**
 * Base currencies and rates for a rule that runs for a caller who was authorized for the document, and who
 * need not read the books: an approval limit and a credit limit are compared whoever sells (ADR-0302).
 * `ExchangeRateService` is the one for a person.
 */
export interface CurrencyReader {
  /** The base currency of every legal entity that has accounting configured. */
  readonly baseCurrencies: (
    tenantId: string,
  ) => Effect.Effect<ReadonlyMap<string, string>, DatabaseFailure>
  readonly latestRate: (question: RateQuestion) => Effect.Effect<RateOfDay | null, DatabaseFailure>
}

export const CurrencyReader = Context.Service<CurrencyReader>("tumaata/CurrencyReader")

export const CurrencyReaderLive = Layer.effect(
  CurrencyReader,
  Effect.map(Database, (database) => ({
    baseCurrencies: (tenantId) =>
      database
        .query(
          (db) =>
            db
              .select({
                legalEntityId: legalEntityAccountingConfigurations.legalEntityId,
                baseCurrency: legalEntityAccountingConfigurations.baseCurrency,
              })
              .from(legalEntityAccountingConfigurations)
              .where(eq(legalEntityAccountingConfigurations.tenantId, tenantId)),
          "accounting.base_currencies",
        )
        .pipe(
          Effect.map((rows) => new Map(rows.map((row) => [row.legalEntityId, row.baseCurrency]))),
        ),
    latestRate: (question) => latestRate(database, question),
  })),
)
