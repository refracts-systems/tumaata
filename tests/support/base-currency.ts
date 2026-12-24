import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { ExchangeRateService } from "../../erp/modules/accounting/mod.ts"
import { partial } from "./partial.ts"

/** Every legal entity keeps its books in IDR, for tests that run without Accounting's tables. */
export const rupiahBaseCurrency = Layer.succeed(
  ExchangeRateService,
  partial<ExchangeRateService>()({
    legalEntityCurrencies: (input: { readonly legalEntityIds: ReadonlyArray<string> }) =>
      Effect.succeed(new Map(input.legalEntityIds.map((id) => [id, "IDR"]))),
  }),
)
