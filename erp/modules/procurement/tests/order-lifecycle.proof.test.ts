import { it } from "@effect/vitest"

import { proveRules } from "../../../../framework/foundation/domain-proof/mod.ts"
import { PurchaseOrderLife } from "./order-lifecycle.proof.ts"

// [PRC-PO-1] [PRC-PO-3]
it.live(
  "proves that a purchase order is confirmed once and never goes back",
  () =>
    proveRules(PurchaseOrderLife, {
      source: new URL("./order-lifecycle.proof.ts", import.meta.url),
      lock: new URL("./order-lifecycle.proof.lock.json", import.meta.url),
    }),
  120_000,
)
