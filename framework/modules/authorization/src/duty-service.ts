import { and, asc, eq, isNull, or, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { dutyRules, tenantMemberships } from "../../../../db/schema/authorization.ts"
import { Database, isDatabaseConstraint } from "../../../foundation/mod.ts"
import { AuthorizationCapabilities } from "./capabilities.ts"
import { AuthorizationService, Capability } from "./contract.ts"
import {
  CreateDutyRuleInput,
  type DutyConflict,
  type DutyRule,
  DutyRuleInput,
  DutyRuleService,
  DutyScopeInput,
} from "./duty-contract.ts"
import { effectiveGrants } from "./effective-grants.ts"
import { DutyRuleExists, DutyRuleInvalid, DutyRuleNotFound } from "./errors.ts"
import { scopedCommand } from "./scoped-command.ts"

const isCapability = Schema.is(Capability)

const toRule = (row: typeof dutyRules.$inferSelect): ReadonlyArray<DutyRule> =>
  // A capability that a later version removed is held by nobody, so its rule is not shown.
  isCapability(row.firstCapability) && isCapability(row.secondCapability)
    ? [
        {
          id: row.id,
          tenantId: row.tenantId,
          first: row.firstCapability,
          second: row.secondCapability,
          risk: row.risk,
          createdBy: row.createdBy,
          createdAt: row.createdAt.toISOString(),
        },
      ]
    : []

export const makeDutyRuleService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const authorized = scopedCommand(authorization)

  const list = Effect.fn("DutyRuleService.list")(function* (
    input: Schema.Codec.Encoded<typeof DutyScopeInput>,
  ) {
    const { tenantId } = yield* authorized(
      DutyScopeInput,
      AuthorizationCapabilities.dutyRuleRead,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(dutyRules)
          .where(and(eq(dutyRules.tenantId, tenantId), isNull(dutyRules.removedAt)))
          .orderBy(asc(dutyRules.id)),
      "authorization.duty_rule.list",
    )

    return rows.flatMap(toRule)
  })

  const create = Effect.fn("DutyRuleService.create")(function* (
    input: Schema.Codec.Encoded<typeof CreateDutyRuleInput>,
  ) {
    const { principal, tenantId, first, second, risk } = yield* authorized(
      CreateDutyRuleInput,
      AuthorizationCapabilities.dutyRuleConfigure,
    )(input)

    if (first === second) {
      return yield* Effect.fail(new DutyRuleInvalid({ tenantId, capability: first }))
    }

    // The pair has no direction, so it is stored in one order and is unique in it.
    const [firstCapability, secondCapability] = first < second ? [first, second] : [second, first]

    const rows = yield* database
      .query(
        (db) =>
          db
            .insert(dutyRules)
            .values({
              tenantId,
              firstCapability,
              secondCapability,
              risk,
              createdBy: principal.userAccountId,
            })
            .returning(),
        "authorization.duty_rule.create",
      )
      .pipe(
        Effect.mapError((error) =>
          isDatabaseConstraint(error, "duty_rules_pair_key")
            ? new DutyRuleExists({ tenantId, first, second })
            : error,
        ),
      )

    return rows.flatMap(toRule)[0]!
  })

  const remove = Effect.fn("DutyRuleService.remove")(function* (
    input: Schema.Codec.Encoded<typeof DutyRuleInput>,
  ) {
    const { principal, tenantId, ruleId } = yield* authorized(
      DutyRuleInput,
      AuthorizationCapabilities.dutyRuleConfigure,
    )(input)

    const removed = yield* database.query(
      (db) =>
        db
          .update(dutyRules)
          .set({ removedAt: sql`now()`, removedBy: principal.userAccountId })
          .where(
            and(
              eq(dutyRules.tenantId, tenantId),
              eq(dutyRules.id, ruleId),
              isNull(dutyRules.removedAt),
            ),
          )
          .returning({ id: dutyRules.id }),
      "authorization.duty_rule.remove",
    )

    if (removed.length === 0) return yield* Effect.fail(new DutyRuleNotFound({ tenantId, ruleId }))
  })

  const conflicts = Effect.fn("DutyRuleService.conflicts")(function* (
    input: Schema.Codec.Encoded<typeof DutyScopeInput>,
  ) {
    const { tenantId } = yield* authorized(
      DutyScopeInput,
      AuthorizationCapabilities.dutyRuleRead,
    )(input)

    const rows = yield* database.query((db) => {
      const { held: first, active } = effectiveGrants(db)
      const { held: second } = effectiveGrants(db, "other_held")

      return db
        .selectDistinct({
          ruleId: dutyRules.id,
          userAccountId: first.userAccountId,
          // A tenant-wide grant applies in every entity, so the pair applies where the other does.
          legalEntityId: sql<
            string | null
          >`coalesce(${first.legalEntityId}, ${second.legalEntityId})`.as("applies_in"),
        })
        .from(dutyRules)
        .innerJoin(
          first,
          and(
            eq(first.tenantId, dutyRules.tenantId),
            eq(first.capability, dutyRules.firstCapability),
          ),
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
          ),
        )
        .innerJoin(tenantMemberships, active)
        .where(and(eq(dutyRules.tenantId, tenantId), isNull(dutyRules.removedAt)))
        .orderBy(asc(dutyRules.id), asc(first.userAccountId), sql`applies_in`)
    }, "authorization.duty_rule.conflicts")

    const people = Map.groupBy(rows, (row) => `${row.ruleId}/${row.userAccountId}`)

    return [...people.values()].map((found): DutyConflict => {
      const entities = found.flatMap(({ legalEntityId }) =>
        legalEntityId === null ? [] : [legalEntityId],
      )

      return {
        ruleId: found[0]!.ruleId,
        userAccountId: found[0]!.userAccountId,
        legalEntityIds: entities.length < found.length ? null : entities,
      }
    })
  })

  return { list, create, remove, conflicts } satisfies DutyRuleService
})

export const DutyRulesLive = Layer.effect(DutyRuleService, makeDutyRuleService)
