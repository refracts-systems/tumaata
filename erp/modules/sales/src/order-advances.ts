import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"

import type { DatabaseFailure } from "../../../../framework/foundation/mod.ts"

/**
 * What came in for an order before its invoices, less what was given back. Sales asks and Settlement
 * answers through the runtime, because Settlement depends on Sales by way of Billing (ADR-0200).
 */
export interface OrderAdvancesReceived {
  readonly received: (input: {
    readonly tenantId: string
    readonly orderId: string
  }) => Effect.Effect<string, DatabaseFailure>
}

export const OrderAdvancesReceived = Context.Service<OrderAdvancesReceived>(
  "tumaata/Sales/OrderAdvancesReceived",
)
