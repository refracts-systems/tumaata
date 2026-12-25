import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { PurchaseOrderLayout } from "../../erp/modules/procurement/mod.ts"
import { partial } from "./partial.ts"

/** Purchase orders without a print layout, for tests that confirm one and print nothing. */
export const noOrderLayout = Layer.succeed(
  PurchaseOrderLayout,
  partial<PurchaseOrderLayout>()({ resolvedVersionId: () => Effect.succeed(null) }),
)
