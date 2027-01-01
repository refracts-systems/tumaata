import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { ApprovalCurrencies } from "../../../framework/modules/approvals/mod.ts"
import { CurrencyReader, translateAmount } from "../../modules/accounting/mod.ts"
import { LegalEntityDayService, todayOf } from "../../modules/party/mod.ts"

/** Approval limits are compared in one currency, with the rates of Accounting on the entity's own day. */
export const ApprovalCurrenciesLive = Layer.effect(
  ApprovalCurrencies,
  Effect.gen(function* () {
    const reader = yield* CurrencyReader
    const days = yield* LegalEntityDayService

    return {
      baseCurrencies: reader.baseCurrencies,
      convert: Effect.fnUntraced(function* (input) {
        const { tenantId, legalEntityId, amount, fromCurrency, toCurrency } = input

        const found = yield* reader.latestRate({
          tenantId,
          fromCurrency,
          toCurrency,
          asOf: input.asOf ?? (yield* todayOf(days, { tenantId, legalEntityId })),
        })

        return found === null ? null : { ...found, amount: translateAmount(amount, found.rate) }
      }),
    }
  }),
)
