import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { ListEntity } from "../../../framework/modules/list-filters/mod.ts"
import { GeneralLedgerService } from "../../modules/accounting/mod.ts"
import { LegalEntityDayService } from "../../modules/party/mod.ts"

/** The day and the currency of a legal entity for every list, from the modules that own them (ADR-0288). */
export const ListEntityLive = Layer.effect(
  ListEntity,
  Effect.gen(function* () {
    const ledger = yield* GeneralLedgerService
    const days = yield* LegalEntityDayService

    return {
      day: (entity) =>
        days.current(entity).pipe(
          // The list authorized its reader in this legal entity, and its tenant has a time zone.
          Effect.catchTags({ LegalEntityNotFound: Effect.die, TenantTimeZoneUnknown: Effect.die }),
        ),
      // An entity that keeps no books has no amounts to compare either.
      currency: (entity) =>
        ledger
          .baseCurrency(entity)
          .pipe(Effect.catchTag("AccountingLegalEntityNotFound", () => Effect.succeed(undefined))),
    } satisfies ListEntity
  }),
)
