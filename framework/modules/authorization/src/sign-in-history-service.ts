import { and, desc, eq, inArray, lt, max, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as Schema from "effect/Schema"

import { signInEvents, tenantMemberships } from "../../../../db/schema/authorization.ts"
import { Database } from "../../../foundation/mod.ts"
import { AuthorizationCapabilities } from "./capabilities.ts"
import { AuthorizationService } from "./contract.ts"
import { scopedCommand } from "./scoped-command.ts"
import {
  ListSignInEventsInput,
  signInFailureSpike,
  signInHistoryDays,
  SignInHistoryScopeInput,
  SignInHistoryService,
  SignInRecorder,
  type SignInToRecord,
} from "./sign-in-history-contract.ts"

export const makeSignInHistoryService = Effect.gen(function* () {
  const database = yield* Database
  const authorized = scopedCommand(yield* AuthorizationService)
  const capability = AuthorizationCapabilities.signInHistoryRead

  const list = Effect.fn("SignInHistoryService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListSignInEventsInput>,
  ) {
    const { tenantId, userAccountId, kind, after, limit } = yield* authorized(
      ListSignInEventsInput,
      capability,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(signInEvents)
          .where(
            and(
              eq(signInEvents.tenantId, tenantId),
              userAccountId === undefined
                ? undefined
                : eq(signInEvents.userAccountId, userAccountId),
              kind === undefined ? undefined : eq(signInEvents.kind, kind),
              after === undefined
                ? undefined
                : sql`(${signInEvents.occurredAt}, ${signInEvents.id}) < (
                    select ${signInEvents.occurredAt}, ${signInEvents.id} from ${signInEvents}
                    where ${signInEvents.tenantId} = ${tenantId} and ${signInEvents.id} = ${after})`,
            ),
          )
          .orderBy(desc(signInEvents.occurredAt), desc(signInEvents.id))
          .limit(limit ?? 100),
      "authorization.sign_in_history.list",
    )

    return rows.map(({ occurredAt, id, ...row }) => ({
      id,
      userAccountId: row.userAccountId,
      kind: row.kind,
      occurredAt: occurredAt.toISOString(),
    }))
  })

  const hasFailureSpike = Effect.fn("SignInHistoryService.hasFailureSpike")(function* (
    input: Schema.Codec.Encoded<typeof SignInHistoryScopeInput>,
    at: Date,
  ) {
    const { tenantId } = yield* authorized(SignInHistoryScopeInput, capability)(input)
    const { failures, minutes } = signInFailureSpike
    const now = at.toISOString()

    // The failure that is so many places back lies within the minutes.
    const found = yield* database.query(
      (db) =>
        db.execute(sql`
          select 1 from (
            select ${signInEvents.occurredAt} as at,
              lag(${signInEvents.occurredAt}, ${failures - 1}::integer) over (order by ${signInEvents.occurredAt}) as first
            from ${signInEvents}
            where ${signInEvents.tenantId} = ${tenantId}
              and ${signInEvents.kind} in ('password_failed', 'second_factor_failed')
              and ${signInEvents.occurredAt} > ${now}::timestamptz - interval '1 day'
              and ${signInEvents.occurredAt} <= ${now}::timestamptz
          ) failure
          where at - first <= make_interval(mins => ${minutes}::integer)
          limit 1`),
      "authorization.sign_in_history.spike",
    )

    return found.length > 0
  })

  return { list, hasFailureSpike } satisfies SignInHistoryService
})

export const SignInHistoryLive = Layer.effect(SignInHistoryService, makeSignInHistoryService)

export const makeSignInRecorder = Effect.gen(function* () {
  const database = yield* Database

  const record = Effect.fn("SignInRecorder.record")(function* (
    events: ReadonlyArray<SignInToRecord>,
  ) {
    if (events.length === 0) return

    const members = yield* database.query(
      (db) =>
        db
          .select({
            tenantId: tenantMemberships.tenantId,
            userAccountId: tenantMemberships.userAccountId,
          })
          .from(tenantMemberships)
          .where(
            and(
              eq(tenantMemberships.status, "active"),
              inArray(tenantMemberships.userAccountId, [
                ...new Set(events.map(({ userAccountId }) => userAccountId)),
              ]),
            ),
          ),
      "authorization.sign_in_history.members",
    )

    const rows = events.flatMap((event) =>
      members
        .filter(({ userAccountId }) => userAccountId === event.userAccountId)
        .map(({ tenantId }) => ({ tenantId, ...event })),
    )

    if (rows.length === 0) return

    yield* database.query(
      (db) => db.insert(signInEvents).values(rows).onConflictDoNothing(),
      "authorization.sign_in_history.record",
    )
  })

  const newest = database
    .query(
      (db) => db.select({ at: max(signInEvents.occurredAt) }).from(signInEvents),
      "authorization.sign_in_history.newest",
    )
    .pipe(Effect.map(([row]) => row?.at ?? null))

  const removeOld = database
    .query(
      (db) =>
        db
          .delete(signInEvents)
          .where(
            lt(
              signInEvents.occurredAt,
              sql`now() - make_interval(days => ${signInHistoryDays}::integer)`,
            ),
          ),
      "authorization.sign_in_history.remove_old",
    )
    .pipe(Effect.asVoid)

  return { record, newest, removeOld } satisfies SignInRecorder
})

export const SignInRecorderLive = Layer.effect(SignInRecorder, makeSignInRecorder)
