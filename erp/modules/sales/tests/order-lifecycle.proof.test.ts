import { it } from "@effect/vitest"

import { proveRules } from "../../../../framework/foundation/domain-proof/mod.ts"
import { SalesOrderLife } from "./order-lifecycle.proof.ts"

// [SAL-ORDER-1] [SAL-ORDER-2]
it.live(
  "proves that a sales order is confirmed once and never goes back",
  () =>
    proveRules(SalesOrderLife, {
      source: new URL("./order-lifecycle.proof.ts", import.meta.url),
      lock: new URL("./order-lifecycle.proof.lock.json", import.meta.url),
    }),
  120_000,
)
