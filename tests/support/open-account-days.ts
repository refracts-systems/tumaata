import * as Layer from "effect/Layer"

import { AccountDays } from "../../erp/modules/accounting/mod.ts"

/** For ledger tests without Settlement: no module has closed a day of an account. */
export const OpenAccountDays = Layer.succeed(AccountDays, {
  whileOpen: (_legalEntity, post) => post,
})
