import { it } from "@effect/vitest"

import { proveRules } from "../../../../framework/foundation/domain-proof/mod.ts"
import { SettledDocument } from "./settlement.proof.ts"

// [BIL-SET-1]
it.live(
  "proves that a settlement never takes more than the open amount",
  () =>
    proveRules(SettledDocument, {
      source: new URL("./settlement.proof.ts", import.meta.url),
      lock: new URL("./settlement.proof.lock.json", import.meta.url),
    }),
  120_000,
)
