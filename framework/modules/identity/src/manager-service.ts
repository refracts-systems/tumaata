import { and, asc, eq, isNull, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { membershipManagers } from "../../../../db/schema/membership-managers.ts"
import { Database, isDatabaseConstraint } from "../../../foundation/mod.ts"
import { IdentityCapabilities } from "./capabilities.ts"
import { ManagedMemberNotFound, ManagerNotActiveMember, SelfManagerForbidden } from "./errors.ts"
import {
  IdentityMembershipAccess,
  ListManagersInput,
  type MembershipManager,
  MembershipManagerService,
  SetManagerInput,
} from "./manager-contract.ts"

type Row = typeof membershipManagers.$inferSelect

const isUuid = Schema.is(Schema.String.check(Schema.isUUID()))

const toManager = (row: Row): MembershipManager => ({
  userAccountId: row.userAccountId,
  managerId: row.managerId,
  setBy: row.setBy,
  setAt: row.createdAt.toISOString(),
})

const currentOf = (member: { readonly tenantId: string; readonly userAccountId: string }) =>
  and(
    eq(membershipManagers.tenantId, member.tenantId),
    eq(membershipManagers.userAccountId, member.userAccountId),
    isNull(membershipManagers.endedAt),
  )

export const makeMembershipManagerService = Effect.gen(function* () {
  const database = yield* Database
  const access = yield* IdentityMembershipAccess

  const current = (member: { readonly tenantId: string; readonly userAccountId: string }) =>
    database
      .query(
        (db) => db.select().from(membershipManagers).where(currentOf(member)),
        "identity.membership_manager.current",
      )
      .pipe(Effect.map((rows) => rows[0]))

  const currentIn = (tenantId: string) =>
    database.query(
      (db) =>
        db
          .select()
          .from(membershipManagers)
          .where(and(eq(membershipManagers.tenantId, tenantId), isNull(membershipManagers.endedAt)))
          .orderBy(asc(membershipManagers.id)),
      "identity.membership_manager.list",
    )

  const requireManager = Effect.fnUntraced(function* (
    tenantId: string,
    userAccountId: string,
    managerId: string,
  ) {
    if (managerId === userAccountId) {
      return yield* Effect.fail(new SelfManagerForbidden({ tenantId, userAccountId }))
    }

    if (!(yield* access.isActiveMember({ tenantId, userAccountId: managerId }))) {
      return yield* Effect.fail(new ManagerNotActiveMember({ tenantId, managerId }))
    }
  })

  const insert = (values: typeof membershipManagers.$inferInsert) =>
    database
      .query(
        (db) => db.insert(membershipManagers).values(values).returning(),
        "identity.membership_manager.set",
      )
      .pipe(
        Effect.map((rows) => toManager(rows[0]!)),
        Effect.mapError((error) => {
          const { tenantId, userAccountId, managerId } = values

          if (isDatabaseConstraint(error, "membership_managers_member_fkey", "23503")) {
            return new ManagedMemberNotFound({ tenantId, userAccountId })
          }

          return isDatabaseConstraint(error, "membership_managers_manager_fkey", "23503")
            ? new ManagerNotActiveMember({ tenantId, managerId })
            : error
        }),
      )

  const set = Effect.fn("MembershipManagerService.set")(function* (
    input: Schema.Codec.Encoded<typeof SetManagerInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(SetManagerInput)(input)
    const { principal, tenantId, userAccountId, managerId } = decoded

    yield* access.authorize({
      principal,
      tenantId,
      capability: IdentityCapabilities.membershipManagerSet,
    })

    if (managerId !== null) yield* requireManager(tenantId, userAccountId, managerId)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        // Two changes for one member run one after the other, also when there is no row to lock.
        yield* database.query(
          (db) =>
            db.execute(
              sql`select pg_advisory_xact_lock(hashtextextended(${`identity.manager:${tenantId}:${userAccountId}`}, 0))`,
            ),
          "identity.membership_manager.lock",
        )

        const before = yield* current(decoded)

        if (before !== undefined && before.managerId === managerId) return toManager(before)

        yield* database.query(
          (db) =>
            db
              .update(membershipManagers)
              .set({ endedAt: sql`now()`, endedBy: principal.userAccountId })
              .where(currentOf(decoded)),
          "identity.membership_manager.end",
        )

        return managerId === null
          ? null
          : yield* insert({ tenantId, userAccountId, managerId, setBy: principal.userAccountId })
      }),
      "identity.membership_manager.set.atomic",
    )
  })

  const list = Effect.fn("MembershipManagerService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListManagersInput>,
  ) {
    const { principal, tenantId } = yield* Schema.decodeUnknownEffect(ListManagersInput)(input)
    yield* access.authorize({ principal, tenantId, capability: IdentityCapabilities.directoryRead })

    return (yield* currentIn(tenantId)).map(toManager)
  })

  const managersIn = Effect.fn("MembershipManagerService.managersIn")(function* (tenantId: string) {
    const rows = yield* currentIn(tenantId)

    return new Map(rows.map(({ userAccountId, managerId }) => [userAccountId, managerId]))
  })

  const managerOf = Effect.fn("MembershipManagerService.managerOf")(function* (member: {
    readonly tenantId: string
    readonly userAccountId: string
  }) {
    // A background principal is not an account, so it has no manager.
    if (!isUuid(member.userAccountId)) return null

    return (yield* current(member))?.managerId ?? null
  })

  return { set, list, managerOf, managersIn } satisfies MembershipManagerService
})

export const MembershipManagersLive = Layer.effect(
  MembershipManagerService,
  makeMembershipManagerService,
)
