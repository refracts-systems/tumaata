import { and, asc, desc, eq } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { nonWorkingDays, workingCalendars, serviceHours } from "../../../../db/schema/situations.ts"
import {
  Database,
  type DatabaseFailure,
  type DatabaseService,
  isDatabaseConstraint,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import { calendarOf } from "./calendar-store.ts"
import { ServiceHoursChanged } from "./errors.ts"
import { defaultHours, type PublishedHours, withDaysOff, ServiceHours } from "./service-time.ts"

type Entity = { readonly tenantId: string; readonly legalEntityId: string }

/** The published versions of a legal entity's hours, and the calendar that stands in for them. */
export const makeHoursStore = (database: DatabaseService) => {
  const latest = ({ tenantId, legalEntityId }: Entity) =>
    database
      .query(
        (db) =>
          db
            .select()
            .from(serviceHours)
            .where(
              and(
                eq(serviceHours.tenantId, tenantId),
                eq(serviceHours.legalEntityId, legalEntityId),
              ),
            )
            .orderBy(desc(serviceHours.version))
            .limit(1),
        "situations.hours.latest",
      )
      .pipe(Effect.map((rows) => rows[0]))

  const calendar = ({ tenantId, legalEntityId }: Entity) =>
    Effect.gen(function* () {
      const header = (yield* database.query(
        (db) =>
          db
            .select()
            .from(workingCalendars)
            .where(
              and(
                eq(workingCalendars.tenantId, tenantId),
                eq(workingCalendars.legalEntityId, legalEntityId),
              ),
            ),
        "situations.calendar.header",
      ))[0]

      const days = yield* database.query(
        (db) =>
          db
            .select()
            .from(nonWorkingDays)
            .where(
              and(
                eq(nonWorkingDays.tenantId, tenantId),
                eq(nonWorkingDays.legalEntityId, legalEntityId),
              ),
            )
            .orderBy(asc(nonWorkingDays.day)),
        "situations.calendar.non_working",
      )

      return calendarOf(header, days)
    })

  const load = (entity: Entity) =>
    Effect.gen(function* () {
      const row = yield* latest(entity)
      const { weekdays, days } = yield* calendar(entity)

      if (row === undefined) return defaultHours(weekdays, days)

      const published = yield* Schema.decodeUnknownEffect(ServiceHours)({
        version: row.version,
        timeZone: row.timeZone,
        weekly: row.weekly,
        exceptions: row.exceptions,
        nominalDayMinutes: row.nominalDayMinutes,
      })

      return withDaysOff(published, days)
    })

  const publish = ({
    tenantId,
    legalEntityId,
    principal,
    hours,
  }: Entity & {
    readonly principal: { readonly userAccountId: string }
    readonly hours: PublishedHours
  }) =>
    Effect.gen(function* () {
      const last = yield* latest({ tenantId, legalEntityId })

      yield* database
        .query(
          (db) =>
            db.insert(serviceHours).values({
              tenantId,
              legalEntityId,
              version: (last?.version ?? 0) + 1,
              ...hours,
              publishedBy: principal.userAccountId,
            }),
          "situations.hours.publish",
        )
        .pipe(
          Effect.mapError((error) =>
            isDatabaseConstraint(error, "service_hours_pkey")
              ? new ServiceHoursChanged({ tenantId, legalEntityId })
              : error,
          ),
        )

      return yield* load({ tenantId, legalEntityId })
    })

  return { calendar, load, publish }
}

export const HoursOfInput = Schema.Struct({ tenantId: Uuid, legalEntityId: Uuid })

/**
 * The service hours of a legal entity as a port other modules call after they have authorized
 * their own caller, the way numbering is called (ADR-0132). It holds no business fact of the
 * caller's: the caller counts with `serviceMillis` and `serviceUntil` and keeps the hours it used.
 */
export interface WorkingCalendar {
  readonly hoursOf: (
    input: Schema.Codec.Encoded<typeof HoursOfInput>,
  ) => Effect.Effect<ServiceHours, DatabaseFailure | Schema.SchemaError>
}

export const WorkingCalendar = Context.Service<WorkingCalendar>("tumaata/WorkingCalendar")

export const makeWorkingCalendar = Effect.gen(function* () {
  const { load } = makeHoursStore(yield* Database)

  const hoursOf = Effect.fn("WorkingCalendar.hoursOf")(function* (
    input: Schema.Codec.Encoded<typeof HoursOfInput>,
  ) {
    return yield* load(yield* Schema.decodeUnknownEffect(HoursOfInput)(input))
  })

  return { hoursOf } satisfies WorkingCalendar
})

export const WorkingCalendarLive = Layer.effect(WorkingCalendar, makeWorkingCalendar)
