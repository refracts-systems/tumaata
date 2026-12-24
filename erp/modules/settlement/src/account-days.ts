import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { Database } from "../../../../framework/foundation/mod.ts"
import { AccountDayClosed, AccountDays } from "../../accounting/mod.ts"
import { makeCashDays } from "./cash-days.ts"

/** Keeps a manual journal off the cash drawer on a day whose cash is counted or closed (ADR-0193). */
export const CashAccountDaysLive = Layer.effect(
  AccountDays,
  Effect.map(Database, (database): AccountDays => {
    const days = makeCashDays(database)

    return {
      whileOpen: (legalEntity, post) =>
        database.withTransaction(
          Effect.gen(function* () {
            yield* days.lock(legalEntity, "pay")
            const entry = yield* post

            // The posting names the accounts, also those that a posting rule chose.
            yield* days
              .requireOpen(legalEntity, {
                day: entry.postingDate,
                accountIds: entry.lines.map(({ accountId }) => accountId),
              })
              .pipe(
                Effect.catchTag("CashDayClosed", ({ tenantId, legalEntityId, closedThrough }) =>
                  Effect.fail(new AccountDayClosed({ tenantId, legalEntityId, closedThrough })),
                ),
              )

            return entry
          }),
          "settlement.account_day.post",
        ),
    }
  }),
)
