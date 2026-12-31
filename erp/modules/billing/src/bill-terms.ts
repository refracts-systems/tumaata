import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"

import type { DatabaseFailure } from "../../../../framework/foundation/mod.ts"

/** How long a supplier waits for its money. Settlement keeps the terms, and the runtime brings them (BIL-BILL-8). */
export const BillPayableTerms = Context.Service<{
  readonly read: (
    tenantId: string,
    partyId: string,
  ) => Effect.Effect<{ readonly netDays: number }, DatabaseFailure>
}>("tumaata/Billing/BillPayableTerms")
