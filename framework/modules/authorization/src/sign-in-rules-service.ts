import { desc, eq, ne, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import type * as Schema from "effect/Schema"

import { signInRuleChanges, tenantMemberships } from "../../../../db/schema/authorization.ts"
import { Database } from "../../../foundation/mod.ts"
import { SignInRulesProvider } from "../../auth/mod.ts"
import { AuthorizationCapabilities } from "./capabilities.ts"
import { AuthorizationService } from "./contract.ts"
import { SignInRulesFixed } from "./errors.ts"
import { scopedCommand } from "./scoped-command.ts"
import {
  ChangeSignInRulesInput,
  type SignInRules,
  SignInRulesScopeInput,
  SignInRulesService,
} from "./sign-in-rules-contract.ts"

export const makeSignInRulesService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const provider = yield* Effect.serviceOption(SignInRulesProvider)
  const authorized = scopedCommand(authorization)
  const capability = AuthorizationCapabilities.signInRulesConfigure

  /** The provider has one set of rules, so a tenant may change them only while it is the only one. */
  const isShared = (tenantId: string) =>
    database
      .query(
        (db) =>
          db
            .select({ tenantId: tenantMemberships.tenantId })
            .from(tenantMemberships)
            .where(ne(tenantMemberships.tenantId, tenantId))
            .limit(1),
        "authorization.sign_in_rules.shared",
      )
      .pipe(Effect.map((others) => others.length > 0))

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

    return {
      fixedBecause: (yield* isShared(tenantId)) ? "shared_with_other_tenants" : null,
      rules: yield* provider.value.read,
      lastChange,
    } satisfies SignInRules
  })

  const read = Effect.fn("SignInRulesService.read")(function* (
    input: Schema.Codec.Encoded<typeof SignInRulesScopeInput>,
  ) {
    const { tenantId } = yield* authorized(SignInRulesScopeInput, capability)(input)

    return yield* readRules(tenantId)
  })

  const change = Effect.fn("SignInRulesService.change")(function* (
    input: Schema.Codec.Encoded<typeof ChangeSignInRulesInput>,
  ) {
    const { principal, tenantId, ...rules } = yield* authorized(
      ChangeSignInRulesInput,
      capability,
    )(input)

    const refuse = (reason: SignInRulesFixed["reason"]) =>
      Effect.fail(new SignInRulesFixed({ tenantId, reason }))

    // An emergency sign-in works in the ERP but does not change who gets in (ADR-0239).
    if (principal.authentication === "emergency") return yield* refuse("emergency_session")

    if (Option.isNone(provider)) return yield* refuse("own_provider")

    if (yield* isShared(tenantId)) return yield* refuse("shared_with_other_tenants")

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
        yield* database.query(
          (db) =>
            db
              .insert(signInRuleChanges)
              .values({ tenantId, ...rules, changedBy: principal.userAccountId }),
          "authorization.sign_in_rules.change",
        )
        yield* provider.value.change(rules)
      }),
    )

    return yield* readRules(tenantId)
  })

  return { read, change } satisfies SignInRulesService
})

export const SignInRulesLive = Layer.effect(SignInRulesService, makeSignInRulesService)
