import { and, eq, gte, isNull, sql } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { dutyExceptions, teams, tenantMemberships } from "../../../../db/schema/authorization.ts"
import { Database, type DatabaseFailure, Uuid } from "../../../foundation/mod.ts"
import { Principal } from "../../auth/mod.ts"
import { AuthorizationCapabilities } from "./capabilities.ts"
import { AuthorizationService, TenantMembershipStatus } from "./contract.ts"
import type { AuthorizationDenied } from "./errors.ts"
import { scopedCommand } from "./scoped-command.ts"

type Member = { readonly tenantId: string; readonly userAccountId: string }

/** One kind of work that can stand in a person's name, counted by the module that owns it. */
export type MemberWorkSource = {
  readonly kind: string
  readonly count: (member: Member) => Effect.Effect<number, DatabaseFailure>
}

/** What the modules above Authorization count; each adds its own with `contributeMemberWork`. */
export const MemberWorkSources = Context.Reference<ReadonlyArray<MemberWorkSource>>(
  "tumaata/MemberWorkSources",
  { defaultValue: () => [] },
)

/** Adds the counts of one owner to those that the Layers under it contribute. */
export const contributeMemberWork = <E, R>(
  sources: Effect.Effect<ReadonlyArray<MemberWorkSource>, E, R>,
) =>
  Layer.effect(
    MemberWorkSources,
    Effect.gen(function* () {
      const others = yield* MemberWorkSources

      return [...others, ...(yield* sources)]
    }),
  )

export const MemberWorkInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  userAccountId: Uuid,
})

/** What stands in the name of one person now, and has to go to somebody else when they leave. */
export const MemberWork = Schema.Struct({
  userAccountId: Uuid,
  /** Null for somebody who is no member any more; their work can still be open. */
  status: Schema.NullOr(TenantMembershipStatus),
  /** Only the kinds with something in them, by the name of their owner. */
  work: Schema.Array(Schema.Struct({ kind: Schema.String, count: Schema.Int })),
})

export type MemberWork = Schema.Schema.Type<typeof MemberWork>

export interface MemberWorkService {
  /** Needs the right to read memberships of the tenant. It names no document. */
  readonly read: (
    input: Schema.Codec.Encoded<typeof MemberWorkInput>,
  ) => Effect.Effect<MemberWork, AuthorizationDenied | DatabaseFailure | Schema.SchemaError>
}

export const MemberWorkService = Context.Service<MemberWorkService>("tumaata/MemberWorkService")

const total = sql<number>`count(*)::int`

export const makeMemberWorkService = Effect.gen(function* () {
  const database = yield* Database
  const authorized = scopedCommand(yield* AuthorizationService)

  const own: ReadonlyArray<MemberWorkSource> = [
    {
      kind: "authorization.team",
      count: ({ tenantId, userAccountId }) =>
        database
          .query(
            (db) =>
              db
                .select({ total })
                .from(teams)
                .where(
                  and(
                    eq(teams.tenantId, tenantId),
                    eq(teams.owner, userAccountId),
                    isNull(teams.removedAt),
                  ),
                ),
            "authorization.member_work.teams",
          )
          .pipe(Effect.map((rows) => rows[0]!.total)),
    },
    {
      // They answer for the risk while the exception holds (ADR-0199).
      kind: "authorization.duty_exception",
      count: ({ tenantId, userAccountId }) =>
        database
          .query(
            (db) =>
              db
                .select({ total })
                .from(dutyExceptions)
                .where(
                  and(
                    eq(dutyExceptions.tenantId, tenantId),
                    eq(dutyExceptions.owner, userAccountId),
                    isNull(dutyExceptions.endedAt),
                    gte(dutyExceptions.validTo, sql`(now() at time zone 'UTC')::date`),
                  ),
                ),
            "authorization.member_work.duty_exceptions",
          )
          .pipe(Effect.map((rows) => rows[0]!.total)),
    },
  ]

  const sources = [...own, ...(yield* MemberWorkSources)]

  const read = Effect.fn("MemberWorkService.read")(function* (
    input: Schema.Codec.Encoded<typeof MemberWorkInput>,
  ) {
    const { tenantId, userAccountId } = yield* authorized(
      MemberWorkInput,
      AuthorizationCapabilities.tenantMembershipRead,
    )(input)

    const member = { tenantId, userAccountId }

    const [membership] = yield* database.query(
      (db) =>
        db
          .select({ status: tenantMemberships.status })
          .from(tenantMemberships)
          .where(
            and(
              eq(tenantMemberships.tenantId, tenantId),
              eq(tenantMemberships.userAccountId, userAccountId),
            ),
          ),
      "authorization.member_work.membership",
    )

    const work = yield* Effect.forEach(sources, ({ kind, count }) =>
      Effect.map(count(member), (found) => ({ kind, count: found })),
    )

    return {
      userAccountId,
      status: membership?.status ?? null,
      work: work.filter(({ count }) => count > 0),
    } satisfies MemberWork
  })

  return { read } satisfies MemberWorkService
})

export const MemberWorkLive = Layer.effect(MemberWorkService, makeMemberWorkService)
