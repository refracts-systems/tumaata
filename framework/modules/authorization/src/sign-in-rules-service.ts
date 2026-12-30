import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import type * as Schema from "effect/Schema"

import {
  roles,
  signInRuleChanges,
  signInSessions,
  teams,
} from "../../../../db/schema/authorization.ts"
import { Database } from "../../../foundation/mod.ts"
import { SignInRulesProvider } from "../../auth/mod.ts"
import { AuthorizationCapabilities } from "./capabilities.ts"
import { AuthorizationService } from "./contract.ts"
import { SignInRulesFixed, SignInRulesInvalid } from "./errors.ts"
import { hasOtherTenants } from "./other-tenants.ts"
import { recordRuleChange } from "./rule-change.ts"
import { scopedCommand } from "./scoped-command.ts"
import {
  ChangeSignInRulesInput,
  defaultFailedAttempts,
  type SignInRules,
  SignInRulesScopeInput,
  SignInRulesService,
} from "./sign-in-rules-contract.ts"

type ChosenPeople = (typeof ChangeSignInRulesInput.Type)["secondFactor"]

type LastChange = typeof signInRuleChanges.$inferSelect | undefined

/** The provider asks everybody or nobody, and tumaata asks the rest. */
const secondFactorOf = (isRequired: boolean, last: LastChange): ChosenPeople => {
  const { teamIds, roleIds, trustedNetworks } = last ?? {
    teamIds: [],
    roleIds: [],
    trustedNetworks: [],
  }

  const otherwise = last?.secondFactor === "some" ? "some" : "nobody"

  return { requiredFor: isRequired ? "everyone" : otherwise, teamIds, roleIds, trustedNetworks }
}

const failedAttemptsOf = (pauseAfter: number | null, last: LastChange) =>
  pauseAfter === null
    ? null
    : {
        pauseAfter,
        lockAfter: Math.max(pauseAfter, last?.lockAfter ?? defaultFailedAttempts.lockAfter),
      }

export const makeSignInRulesService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const provider = yield* Effect.serviceOption(SignInRulesProvider)
  const authorized = scopedCommand(authorization)
  const capability = AuthorizationCapabilities.signInRulesConfigure

  /** The provider has one set of rules, so a tenant may change them only while it is the only one. */
  const isShared = (tenantId: string) => hasOtherTenants(database, tenantId)

  const readRules = Effect.fnUntraced(function* (tenantId: string) {
    const [last] = yield* database.query(
      (db) =>
        db
          .select()
          .from(signInRuleChanges)
          .where(eq(signInRuleChanges.tenantId, tenantId))
          .orderBy(desc(signInRuleChanges.id))
          .limit(1),
      "authorization.sign_in_rules.last_change",
    )

    const lastChange =
      last === undefined
        ? null
        : { changedBy: last.changedBy, changedAt: last.createdAt.toISOString() }

    if (Option.isNone(provider)) {
      return { fixedBecause: "own_provider", rules: null, lastChange } satisfies SignInRules
    }

    const { secondFactorRequired, maxFailedAttempts, sessionHours } = yield* provider.value.read

    return {
      fixedBecause: (yield* isShared(tenantId)) ? "shared_with_other_tenants" : null,
      rules: {
        secondFactor: secondFactorOf(secondFactorRequired, last),
        failedAttempts: failedAttemptsOf(maxFailedAttempts, last),
        sessionHours,
      },
      lastChange,
    } satisfies SignInRules
  })

  const read = Effect.fn("SignInRulesService.read")(function* (
    input: Schema.Codec.Encoded<typeof SignInRulesScopeInput>,
  ) {
    const { tenantId } = yield* authorized(SignInRulesScopeInput, capability)(input)

    return yield* readRules(tenantId)
  })

  const isCopied = (signInId: string | undefined) =>
    signInId === undefined
      ? Effect.succeed(false)
      : database
          .query(
            (db) => db.$count(signInSessions, eq(signInSessions.id, signInId)),
            "authorization.sign_in_rules.copied",
          )
          .pipe(Effect.map((copies) => copies > 0))

  /** Refuses teams, roles, and networks that do not exist, and a rule that asks nobody. */
  const requireValid = Effect.fnUntraced(function* (
    tenantId: string,
    signInId: string | undefined,
    { requiredFor, teamIds, roleIds, trustedNetworks }: ChosenPeople,
  ) {
    const refuse = (reason: SignInRulesInvalid["reason"]) =>
      Effect.fail(new SignInRulesInvalid({ tenantId, reason }))

    if (requiredFor === "some" && teamIds.length + roleIds.length + trustedNetworks.length === 0) {
      return yield* refuse("nobody_chosen")
    }

    const [knownTeams, knownRoles, [networks]] = yield* database.query(
      (db) =>
        Promise.all([
          db.$count(
            teams,
            and(
              eq(teams.tenantId, tenantId),
              inArray(teams.id, [...teamIds]),
              isNull(teams.removedAt),
            ),
          ),
          db.$count(
            roles,
            and(
              eq(roles.tenantId, tenantId),
              inArray(roles.id, [...roleIds]),
              isNull(roles.removedAt),
            ),
          ),
          db.execute<{ valid: boolean }>(sql`
            select coalesce(bool_and(pg_input_is_valid(network, 'cidr')), true) valid
            from jsonb_array_elements_text(${JSON.stringify(trustedNetworks)}::jsonb) network`),
        ]),
      "authorization.sign_in_rules.validate",
    )

    if (knownTeams !== new Set(teamIds).size) return yield* refuse("team_not_found")

    if (knownRoles !== new Set(roleIds).size) return yield* refuse("role_not_found")

    if (networks?.valid !== true) return yield* refuse("network_invalid")

    // Without the process that copies sign-ins, the rule would shut out everybody it asks, and whoever
    // turned it on could not turn it off.
    if (requiredFor === "some" && !(yield* isCopied(signInId))) {
      return yield* refuse("sign_ins_not_copied")
    }
  })

  const change = Effect.fn("SignInRulesService.change")(function* (
    input: Schema.Codec.Encoded<typeof ChangeSignInRulesInput>,
  ) {
    const { principal, tenantId, secondFactor, failedAttempts, ...note } = yield* authorized(
      ChangeSignInRulesInput,
      capability,
    )(input)

    const refuse = (reason: SignInRulesFixed["reason"]) =>
      Effect.fail(new SignInRulesFixed({ tenantId, reason }))

    // An emergency sign-in works in the ERP but does not change who gets in (ADR-0239).
    if (principal.authentication === "emergency") return yield* refuse("emergency_session")

    if (Option.isNone(provider)) return yield* refuse("own_provider")

    if (yield* isShared(tenantId)) return yield* refuse("shared_with_other_tenants")

    yield* requireValid(tenantId, principal.signInId, secondFactor)
    const { requiredFor, teamIds, roleIds, trustedNetworks } = secondFactor

    // Written first, so that no change of the rules goes without the name of whoever made it.
    yield* database.withTransaction(
      Effect.gen(function* () {
        yield* database.query(
          (db) =>
            db.execute(
              sql`select pg_advisory_xact_lock(hashtextextended('authorization.sign_in_rules', 0))`,
            ),
          "authorization.sign_in_rules.lock",
        )
        const { rules: before } = yield* readRules(tenantId)
        yield* database.query(
          (db) =>
            db.insert(signInRuleChanges).values({
              tenantId,
              secondFactor: requiredFor,
              teamIds: [...teamIds],
              roleIds: [...roleIds],
              trustedNetworks: [...trustedNetworks],
              maxFailedAttempts: failedAttempts?.pauseAfter ?? null,
              lockAfter: failedAttempts?.lockAfter ?? null,
              changedBy: principal.userAccountId,
            }),
          "authorization.sign_in_rules.change",
        )
        yield* recordRuleChange(
          database,
          {
            tenantId,
            changedBy: principal.userAccountId,
            rule: "authorization.sign_in_rules",
            note,
          },
          { before, after: { ...before, secondFactor, failedAttempts } },
        )
        yield* provider.value.change({
          secondFactorRequired: requiredFor === "everyone",
          maxFailedAttempts: failedAttempts?.pauseAfter ?? null,
        })
      }),
    )

    return yield* readRules(tenantId)
  })

  return { read, change } satisfies SignInRulesService
})

export const SignInRulesLive = Layer.effect(SignInRulesService, makeSignInRulesService)
