import { and, asc, eq, isNull, type SQL, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { dutyExceptions, dutyRules } from "../../../../db/schema/authorization.ts"
import { Database, isDatabaseConstraint, uuidv7 } from "../../../foundation/mod.ts"
import { AuthorizationCapabilities } from "./capabilities.ts"
import { AuthorizationService, Capability } from "./contract.ts"
import {
  CreateDutyRuleInput,
  type DutyConflict,
  type DutyException,
  DutyExceptionInput,
  type DutyRule,
  DutyRuleService,
  DutyScopeInput,
  GiveDutyExceptionInput,
  RemoveDutyRuleInput,
} from "./duty-contract.ts"
import { dutyExceptionInForce, readHeldPairs } from "./duty-conflicts.ts"
import {
  DutyExceptionNotFound,
  DutyExceptionOwnerInvalid,
  DutyRuleExists,
  DutyRuleInvalid,
  DutyRuleNotFound,
  GrantLegalEntityNotFound,
} from "./errors.ts"
import { changeRule } from "./rule-change.ts"
import { requireActiveMember, requireNotPast } from "./recipients.ts"
import { GrantLegalEntities } from "./role-contract.ts"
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

const notEnded = isNull(dutyExceptions.endedAt)

const toException = ({
  exception,
  inForce,
}: {
  readonly exception: typeof dutyExceptions.$inferSelect
  readonly inForce: boolean
}): DutyException => ({
  id: exception.id,
  ruleId: exception.ruleId,
  userAccountId: exception.userAccountId,
  legalEntityId: exception.legalEntityId,
  owner: exception.owner,
  reason: exception.reason,
  validTo: exception.validTo,
  givenBy: exception.givenBy,
  givenAt: exception.createdAt.toISOString(),
  inForce,
})

export const makeDutyRuleService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const legalEntities = yield* GrantLegalEntities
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

  const changeOf = (
    principal: { readonly userAccountId: string },
    tenantId: string,
    id: string,
  ) => ({
    tenantId,
    changedBy: principal.userAccountId,
    rule: "authorization.duty_rule",
    subject: id,
    read: database
      .query(
        (db) =>
          db
            .select({
              first: dutyRules.firstCapability,
              second: dutyRules.secondCapability,
              risk: dutyRules.risk,
            })
            .from(dutyRules)
            .where(
              and(
                eq(dutyRules.tenantId, tenantId),
                eq(dutyRules.id, id),
                isNull(dutyRules.removedAt),
              ),
            ),
        "authorization.duty_rule.get",
      )
      .pipe(Effect.map(([rule]) => rule ?? null)),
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

    const id = uuidv7()

    const insert = database
      .query(
        (db) =>
          db
            .insert(dutyRules)
            .values({
              id,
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

    // The risk of the pair is why the rule exists.
    const rows = yield* changeRule(database, {
      ...changeOf(principal, tenantId, id),
      note: { reason: risk },
      write: insert,
    })

    return rows.flatMap(toRule)[0]!
  })

  const remove = Effect.fn("DutyRuleService.remove")(function* (
    input: Schema.Codec.Encoded<typeof RemoveDutyRuleInput>,
  ) {
    const { principal, tenantId, ruleId, ...note } = yield* authorized(
      RemoveDutyRuleInput,
      AuthorizationCapabilities.dutyRuleConfigure,
    )(input)

    const write = database.query(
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

    const removed = yield* changeRule(database, {
      ...changeOf(principal, tenantId, ruleId),
      note,
      write,
    })

    if (removed.length === 0) return yield* Effect.fail(new DutyRuleNotFound({ tenantId, ruleId }))
  })

  const conflicts = Effect.fn("DutyRuleService.conflicts")(function* (
    input: Schema.Codec.Encoded<typeof DutyScopeInput>,
  ) {
    const { tenantId } = yield* authorized(
      DutyScopeInput,
      AuthorizationCapabilities.dutyRuleRead,
    )(input)

    const pairs = yield* readHeldPairs(database, tenantId)
    const given = yield* readExceptions(and(eq(dutyExceptions.tenantId, tenantId), notEnded))
    const people = Map.groupBy(pairs, (pair) => `${pair.ruleId}/${pair.userAccountId}`)

    return [...people.values()].map((found): DutyConflict => {
      const { ruleId, userAccountId } = found[0]!

      const entities = found.flatMap(({ legalEntityId }) =>
        legalEntityId === null ? [] : [legalEntityId],
      )

      return {
        ruleId,
        userAccountId,
        legalEntityIds: entities.length < found.length ? null : [...new Set(entities)],
        open: found.some(({ excepted }) => !excepted),
        exceptions: given.filter(
          (exception) => exception.ruleId === ruleId && exception.userAccountId === userAccountId,
        ),
      }
    })
  })

  const readExceptions = (filter: SQL | undefined) =>
    database
      .query(
        (db) =>
          db
            .select({ exception: dutyExceptions, inForce: sql<boolean>`${dutyExceptionInForce}` })
            .from(dutyExceptions)
            .where(filter)
            .orderBy(asc(dutyExceptions.id)),
        "authorization.duty_exception.list",
      )
      .pipe(Effect.map((rows) => rows.map(toException)))

  /** Refuses the person as giver or owner of their own exception while another member could be it. */
  const requireOthers = Effect.fnUntraced(function* (
    decoded: Schema.Schema.Type<typeof GiveDutyExceptionInput>,
  ) {
    const { principal, tenantId, userAccountId, owner } = decoded

    if (principal.userAccountId !== userAccountId && owner !== userAccountId) return
    const members = yield* authorization.listActiveMemberIds(tenantId)

    if (members.some((member) => member !== userAccountId)) {
      return yield* Effect.fail(new DutyExceptionOwnerInvalid({ tenantId, userAccountId }))
    }
  })

  const giveException = Effect.fn("DutyRuleService.giveException")(function* (
    input: Schema.Codec.Encoded<typeof GiveDutyExceptionInput>,
  ) {
    const decoded = yield* authorized(
      GiveDutyExceptionInput,
      AuthorizationCapabilities.dutyExceptionConfigure,
    )(input)

    const { principal, tenantId, ruleId, userAccountId, owner, legalEntityId } = decoded
    yield* requireNotPast(database, tenantId, decoded.validTo)
    yield* requireOthers(decoded)
    yield* authorization.getMember({ tenantId, userAccountId })
    yield* requireActiveMember(authorization, tenantId, owner)

    if (legalEntityId !== undefined && !(yield* legalEntities.exists(tenantId, legalEntityId))) {
      return yield* Effect.fail(new GrantLegalEntityNotFound({ tenantId, legalEntityId }))
    }

    return yield* database.withTransaction(
      Effect.gen(function* () {
        // The rule stays while its exception is written.
        const [rule] = yield* database.query(
          (db) =>
            db
              .select({ id: dutyRules.id })
              .from(dutyRules)
              .where(
                and(
                  eq(dutyRules.tenantId, tenantId),
                  eq(dutyRules.id, ruleId),
                  isNull(dutyRules.removedAt),
                ),
              )
              .for("share"),
          "authorization.duty_rule.lock",
        )

        if (rule === undefined) {
          return yield* Effect.fail(new DutyRuleNotFound({ tenantId, ruleId }))
        }

        const [created] = yield* database.query(
          (db) =>
            db
              .insert(dutyExceptions)
              .values({
                tenantId,
                ruleId,
                userAccountId,
                legalEntityId: legalEntityId ?? null,
                owner,
                reason: decoded.reason,
                validTo: decoded.validTo,
                givenBy: principal.userAccountId,
              })
              .returning({ id: dutyExceptions.id }),
          "authorization.duty_exception.give",
        )

        return (yield* readExceptions(eq(dutyExceptions.id, created!.id)))[0]!
      }),
      "authorization.duty_exception.give.atomic",
    )
  })

  const endException = Effect.fn("DutyRuleService.endException")(function* (
    input: Schema.Codec.Encoded<typeof DutyExceptionInput>,
  ) {
    const { principal, tenantId, exceptionId } = yield* authorized(
      DutyExceptionInput,
      AuthorizationCapabilities.dutyExceptionConfigure,
    )(input)

    const ended = yield* database.query(
      (db) =>
        db
          .update(dutyExceptions)
          .set({ endedAt: sql`now()`, endedBy: principal.userAccountId })
          .where(
            and(
              eq(dutyExceptions.tenantId, tenantId),
              eq(dutyExceptions.id, exceptionId),
              notEnded,
            ),
          )
          .returning({ id: dutyExceptions.id }),
      "authorization.duty_exception.end",
    )

    if (ended.length === 0) {
      return yield* Effect.fail(new DutyExceptionNotFound({ tenantId, exceptionId }))
    }
  })

  return { list, create, remove, giveException, endException, conflicts } satisfies DutyRuleService
})

export const DutyRulesLive = Layer.effect(DutyRuleService, makeDutyRuleService)
