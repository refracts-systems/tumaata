import * as Effect from "effect/Effect"
import postgres from "postgres"

import { AuthService, type Principal } from "../../../framework/modules/auth/mod.ts"
import { SalesDocumentService } from "../../modules/sales/mod.ts"
import type { TumaataRuntimeConfiguration } from "../config.ts"
import { serviceLayers } from "../layers.ts"

export interface QuotationExpiryInput {
  readonly tenantId: string
  /** A service account granted `sales.quotation.decide`. */
  readonly principal: Principal
}

/**
 * Expires the sent quotations whose last valid day has passed in the tenant's time zone
 * (`SAL-QUOT-2`). It is one conditional update, so a repeated pass or a second worker changes
 * nothing, and no leased job is needed.
 */
export const expireQuotationsOnce = Effect.fn("QuotationExpiry.runOnce")(function* ({
  tenantId,
  principal,
}: QuotationExpiryInput) {
  const auth = yield* AuthService
  const documents = yield* SalesDocumentService
  const asOf = yield* auth.currentTenantDate(tenantId)

  // An unknown tenant has no date and no quotations.
  if (asOf === undefined) return []

  const expired = yield* documents.expireQuotations({ principal, tenantId, asOf })

  if (expired.length > 0)
    yield* Effect.logInfo("quotations expired", { asOf, count: expired.length })

  return expired
})

/** Expires quotations at an interval; one failed pass is reported and the next still runs. */
export const startQuotationExpiry = (
  url: string,
  input: QuotationExpiryInput,
  configuration: TumaataRuntimeConfiguration,
  intervalMs: number,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const client = postgres(url, { max: 1 })
      yield* Effect.addFinalizer(() => Effect.promise(() => client.end()))

      yield* Effect.forever(
        expireQuotationsOnce(input).pipe(
          Effect.catch((error) => Effect.logError("quotation expiry failed", error._tag)),
          Effect.andThen(Effect.sleep(intervalMs)),
        ),
      ).pipe(Effect.provide(serviceLayers(client, configuration)))
    }),
  )
