import { it } from "@effect/vitest"

import { proveRules } from "../../../../framework/foundation/domain-proof/mod.ts"
import { Reservation, StockBalance } from "./stock.proof.ts"

const source = new URL("./stock.proof.ts", import.meta.url)
const lock = new URL("./stock.proof.lock.json", import.meta.url)

// [INV-STOCK-1] [INV-STOCK-4] [INV-COND-1] [INV-COND-2]
it.live(
  "proves that no movement, reservation, or change of condition breaks a stock balance",
  () => proveRules(StockBalance, { source, lock }),
  120_000,
)

// [INV-STOCK-1]
it.live(
  "proves that a reservation is released or fulfilled once",
  () => proveRules(Reservation, { source, lock }),
  120_000,
)
