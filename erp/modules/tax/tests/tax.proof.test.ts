import { it } from "@effect/vitest"

import { proveRules } from "../../../../framework/foundation/domain-proof/mod.ts"
import { TaxedLine } from "./tax.proof.ts"

// [TAX-CALC-1]
it.live(
  "proves that the tax of a line is the exact tax rounded half up to the cent",
  () =>
    proveRules(TaxedLine, {
      source: new URL("./tax.proof.ts", import.meta.url),
      lock: new URL("./tax.proof.lock.json", import.meta.url),
    }),
  120_000,
)
