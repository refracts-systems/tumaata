import { and, asc, eq, gte, isNull, or, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"

import {
  dutyExceptions,
  dutyRules,
  tenantMemberships,
} from "../../../../db/schema/authorization.ts"
import type { DatabaseService, DrizzleDatabase } from "../../../foundation/mod.ts"
import { currentDay, effectiveGrants } from "./effective-grants.ts"
import { DutyConflictOpen } from "./errors.ts"

/** An exception that was not ended and is not past its last day. */
export const dutyExceptionInForce = and(
  isNull(dutyExceptions.endedAt),
  gte(dutyExceptions.validTo, currentDay),
)

/**
 * Who holds both capabilities of a rule, once per legal entity or warehouse where both apply, with
 * whether an exception in force covers it; one for a legal entity covers its warehouses. A place of null is the whole tenant, which only an exception for the
 * whole tenant covers.
 */
const heldPairs = (db: DrizzleDatabase, tenantId: string, alsoSuspended: boolean) => {
  const { held: first } = effectiveGrants(db)
  const { held: second } = effectiveGrants(db, "other_held")
  // A tenant-wide grant applies in every entity, so the pair applies where the other does.
  const place = sql<string | null>`coalesce(${first.legalEntityId}, ${second.legalEntityId})`
  const warehouse = sql<string | null>`coalesce(${first.warehouseId}, ${second.warehouseId})`

  return db
    .selectDistinct({
      ruleId: dutyRules.id,
      risk: dutyRules.risk,
      userAccountId: first.userAccountId,
      legalEntityId: place.as("applies_in"),
      warehouseId: warehouse.as("applies_in_warehouse"),
      excepted: sql<boolean>`exists (
        select 1 from ${dutyExceptions}
        where ${dutyExceptions.tenantId} = ${dutyRules.tenantId}
          and ${dutyExceptions.ruleId} = ${dutyRules.id}
          and ${dutyExceptions.userAccountId} = ${first.userAccountId}
          and (${dutyExceptions.legalEntityId} is null or ${dutyExceptions.legalEntityId} = ${place})
          and ${dutyExceptionInForce}
      )`.as("excepted"),
    })
    .from(dutyRules)
    .innerJoin(
      first,
      and(eq(first.tenantId, dutyRules.tenantId), eq(first.capability, dutyRules.firstCapability)),
    )
    .innerJoin(
      second,
      and(
        eq(second.tenantId, dutyRules.tenantId),
        eq(second.capability, dutyRules.secondCapability),
        eq(second.userAccountId, first.userAccountId),
        or(
          isNull(first.legalEntityId),
          isNull(second.legalEntityId),
          eq(first.legalEntityId, second.legalEntityId),
        ),
        or(
          isNull(first.warehouseId),
          isNull(second.warehouseId),
          eq(first.warehouseId, second.warehouseId),
        ),
      ),
    )
    .innerJoin(
      tenantMemberships,
      and(
        eq(tenantMemberships.tenantId, dutyRules.tenantId),
        eq(tenantMemberships.userAccountId, first.userAccountId),
        alsoSuspended ? undefined : eq(tenantMemberships.status, "active"),
      ),
    )
    .where(and(eq(dutyRules.tenantId, tenantId), isNull(dutyRules.removedAt)))
    .orderBy(
      asc(dutyRules.id),
      asc(first.userAccountId),
      sql`applies_in`,
      sql`applies_in_warehouse`,
    )
}

export type HeldPair = Awaited<ReturnType<typeof heldPairs>>[number]

/** The conflicts now, of the active members or also of the suspended ones, who may come back. */
export const readHeldPairs = (
  database: DatabaseService,
  tenantId: string,
  { alsoSuspended = false } = {},
) => database.query((db) => heldPairs(db, tenantId, alsoSuspended), "authorization.duty.held_pairs")

/** Makes the changes of one tenant's access wait for each other until the transaction ends. */
export const lockAccess = (database: DatabaseService, tenantId: string) =>
  database.query(
    (db) =>
      db.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`authorization.access:${tenantId}`}, 0))`,
      ),
    "authorization.access.lock",
  )

/**
 * Runs a change of access and refuses it when somebody then holds a pair of duties they did not hold
 * before and no exception covers it (ADR-0199). A conflict that was there already does not stand in
 * the way of another change. It runs in the caller's transaction, so a refused change writes
 * nothing, and changes of one tenant's access wait for each other, so two halves of a pair cannot be
 * given at the same time.
 */
export const guardDuties = <A, E, R>(
  database: DatabaseService,
  tenantId: string,
  change: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    yield* lockAccess(database, tenantId)

    const everyone = { alsoSuspended: true }
    const before = yield* readHeldPairs(database, tenantId, everyone)
    const result = yield* change
    const after = yield* readHeldPairs(database, tenantId, everyone)

    const held = (pair: HeldPair) =>
      before.some(
        ({ ruleId, userAccountId, legalEntityId, warehouseId }) =>
          ruleId === pair.ruleId &&
          userAccountId === pair.userAccountId &&
          (legalEntityId === null || legalEntityId === pair.legalEntityId) &&
          (warehouseId === null || warehouseId === pair.warehouseId),
      )

    const opened = after.filter((pair) => !pair.excepted && !held(pair))

    return opened.length === 0
      ? result
      : yield* Effect.fail(
          new DutyConflictOpen({
            tenantId,
            conflicts: opened.map(({ excepted: _excepted, ...conflict }) => conflict),
          }),
        )
  })
