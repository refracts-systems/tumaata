import { and, eq } from "drizzle-orm"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { legalEntities } from "../../../../db/schema/party.ts"
import {
  CalendarDate,
  calendarDateIn,
  Database,
  type DatabaseFailure,
  TimeZone,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import {
  AuthService,
  Principal,
  type TenantTimeZoneUnknown,
} from "../../../../framework/modules/auth/mod.ts"
import {
  type AuthorizationDenied,
  AuthorizationService,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { PartyCapabilities } from "./capabilities.ts"
import { LegalEntityNotFound } from "./errors.ts"

const EntityInput = { principal: Principal, tenantId: Uuid, legalEntityId: Uuid }

export const GetLegalEntityDayInput = Schema.Struct(EntityInput)

/** Null takes the tenant's time zone again. */
export const SetLegalEntityTimeZoneInput = Schema.Struct({
  ...EntityInput,
  timeZone: Schema.NullOr(TimeZone),
})

/** The calendar day of a legal entity by its own clock (ADR-0192). */
export const LegalEntityDay = Schema.Struct({
  legalEntityId: Uuid,
  /** The zone the day is read in: the entity's own, or the tenant's. */
  timeZone: Schema.String,
  /** Whether the entity has a time zone of its own. */
  own: Schema.Boolean,
  today: CalendarDate,
})

export type LegalEntityDay = Schema.Schema.Type<typeof LegalEntityDay>

type DayFailure = LegalEntityNotFound | TenantTimeZoneUnknown | DatabaseFailure

export interface LegalEntityDayService {
  /** For another module that already authorized its caller. */
  readonly current: (entity: {
    readonly tenantId: string
    readonly legalEntityId: string
  }) => Effect.Effect<LegalEntityDay, DayFailure>
  readonly get: (
    input: Schema.Codec.Encoded<typeof GetLegalEntityDayInput>,
  ) => Effect.Effect<LegalEntityDay, DayFailure | AuthorizationDenied | Schema.SchemaError>
  readonly setTimeZone: (
    input: Schema.Codec.Encoded<typeof SetLegalEntityTimeZoneInput>,
  ) => Effect.Effect<LegalEntityDay, DayFailure | AuthorizationDenied | Schema.SchemaError>
}

export const LegalEntityDayService = Context.Service<LegalEntityDayService>(
  "tumaata/LegalEntityDayService",
)

/**
 * Today by the clock of a legal entity, or by UTC where the entity or its time zone is not known, for what
 * needs some day and must not fail for want of one, such as the latest rate.
 */
export const todayOf = (
  days: Pick<LegalEntityDayService, "current">,
  { tenantId, legalEntityId }: { readonly tenantId: string; readonly legalEntityId: string | null },
): Effect.Effect<string, DatabaseFailure> => {
  const utcToday = Clock.currentTimeMillis.pipe(
    Effect.map((now) => new Date(now).toISOString().slice(0, 10)),
  )

  return legalEntityId === null
    ? utcToday
    : days.current({ tenantId, legalEntityId }).pipe(
        Effect.map(({ today }): string => today),
        Effect.catchTags({
          LegalEntityNotFound: () => utcToday,
          TenantTimeZoneUnknown: () => utcToday,
        }),
      )
}

export const makeLegalEntityDayService = Effect.gen(function* () {
  const database = yield* Database
  const auth = yield* AuthService
  const authorized = scopedCommand(yield* AuthorizationService)

  const current = Effect.fn("LegalEntityDayService.current")(function* (entity: {
    readonly tenantId: string
    readonly legalEntityId: string
  }) {
    const { tenantId, legalEntityId } = entity

    const [row] = yield* database.query(
      (db) =>
        db
          .select({ timeZone: legalEntities.timeZone })
          .from(legalEntities)
          .where(and(eq(legalEntities.tenantId, tenantId), eq(legalEntities.id, legalEntityId))),
      "party.legal_entity.time_zone",
    )

    if (row === undefined) {
      return yield* Effect.fail(new LegalEntityNotFound({ tenantId, legalEntityId }))
    }

    if (row.timeZone !== null) {
      const today = calendarDateIn(row.timeZone, yield* Clock.currentTimeMillis)

      if (today !== undefined) {
        return { legalEntityId, timeZone: row.timeZone, own: true, today } satisfies LegalEntityDay
      }
    }

    const day = yield* auth.currentTenantDay(tenantId)

    if (day === undefined) {
      return yield* Effect.fail(new LegalEntityNotFound({ tenantId, legalEntityId }))
    }

    return {
      legalEntityId,
      timeZone: day.timeZone,
      own: false,
      today: day.date,
    } satisfies LegalEntityDay
  })

  const get = Effect.fn("LegalEntityDayService.get")(function* (
    input: Schema.Codec.Encoded<typeof GetLegalEntityDayInput>,
  ) {
    return yield* current(
      yield* authorized(GetLegalEntityDayInput, PartyCapabilities.partyRead)(input),
    )
  })

  const setTimeZone = Effect.fn("LegalEntityDayService.setTimeZone")(function* (
    input: Schema.Codec.Encoded<typeof SetLegalEntityTimeZoneInput>,
  ) {
    const decoded = yield* authorized(
      SetLegalEntityTimeZoneInput,
      PartyCapabilities.legalEntityConfigure,
    )(input)

    yield* database.query(
      (db) =>
        db
          .update(legalEntities)
          .set({ timeZone: decoded.timeZone?.trim() ?? null, updatedAt: new Date() })
          .where(
            and(
              eq(legalEntities.tenantId, decoded.tenantId),
              eq(legalEntities.id, decoded.legalEntityId),
            ),
          ),
      "party.legal_entity.time_zone.set",
    )

    return yield* current(decoded)
  })

  return { current, get, setTimeZone } satisfies LegalEntityDayService
})

export const LegalEntityDaysLive = Layer.effect(LegalEntityDayService, makeLegalEntityDayService)
