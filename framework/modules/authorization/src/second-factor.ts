import { and, desc, eq, inArray, sql } from "drizzle-orm"
import { unionAll } from "drizzle-orm/pg-core"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import {
  signInRuleChanges,
  signInSessions,
  teamMemberships,
} from "../../../../db/schema/authorization.ts"
import { Database, type DatabaseFailure } from "../../../foundation/mod.ts"
import { ExternalProviderUnavailable, type Principal } from "../../auth/mod.ts"
import { roleHolders, teamMembershipInForce } from "./effective-grants.ts"
import { SecondFactorRequired } from "./errors.ts"

/** The copy of a sign-in arrives a moment after the token, so the first request waits for it. */
const arrival = { tries: 24, pause: "250 millis" } as const

export interface SecondFactorService {
  /** Refuses a person whom the tenant asks for a second factor and who signed in without one. */
  readonly require: (input: {
    readonly principal: Principal
    readonly tenantId: string
  }) => Effect.Effect<void, SecondFactorRequired | ExternalProviderUnavailable | DatabaseFailure>
}

export const SecondFactorService = Context.Service<SecondFactorService>(
  "tumaata/SecondFactorService",
)

type Rule = typeof signInRuleChanges.$inferSelect

export const makeSecondFactorService = Effect.gen(function* () {
  const database = yield* Database

  const ruleOf = (tenantId: string) =>
    database
      .query(
        (db) =>
          db
            .select()
            .from(signInRuleChanges)
            .where(eq(signInRuleChanges.tenantId, tenantId))
            .orderBy(desc(signInRuleChanges.id))
            .limit(1),
        "authorization.second_factor.rule",
      )
      .pipe(Effect.map(([rule]) => rule))

  const isChosen = ({ tenantId, teamIds, roleIds }: Rule, userAccountId: string) =>
    database
      .query((db) => {
        const holders = roleHolders(db)

        const inTeam = db
          .select({ chosen: teamMemberships.teamId })
          .from(teamMemberships)
          .where(
            and(
              eq(teamMemberships.tenantId, tenantId),
              eq(teamMemberships.userAccountId, userAccountId),
              inArray(teamMemberships.teamId, teamIds),
              teamMembershipInForce,
            ),
          )

        const inRole = db
          .select({ chosen: holders.roleId })
          .from(holders)
          .where(
            and(
              eq(holders.tenantId, tenantId),
              eq(holders.userAccountId, userAccountId),
              inArray(holders.roleId, roleIds),
            ),
          )

        return unionAll(inTeam, inRole).limit(1)
      }, "authorization.second_factor.chosen")
      .pipe(Effect.map((rows) => rows.length > 0))

  /** How the person signed in; an unknown address is not a trusted one. */
  const readSignIn = (signInId: string, trustedNetworks: ReadonlyArray<string>) =>
    database
      .query(
        (db) =>
          db
            .select({
              providerSessionId: signInSessions.providerSessionId,
              secondFactor: signInSessions.secondFactor,
              trusted: sql<boolean>`exists (
                select 1 from jsonb_array_elements_text(${JSON.stringify(trustedNetworks)}::jsonb) network
                where ${signInSessions.ipAddress} <<= network::cidr
              )`,
            })
            .from(signInSessions)
            .where(eq(signInSessions.id, signInId)),
        "authorization.second_factor.sign_in",
      )
      .pipe(Effect.map(([row]) => row))

  const signInOf = Effect.fnUntraced(function* (
    signInId: string | undefined,
    trustedNetworks: ReadonlyArray<string>,
  ) {
    if (signInId !== undefined) {
      for (let tries = 0; tries < arrival.tries; tries += 1) {
        const found = yield* readSignIn(signInId, trustedNetworks)

        if (found !== undefined) return found
        yield* Effect.sleep(arrival.pause)
      }
    }

    // Nobody can say how they signed in, so nobody is let in as if they had used a second factor.
    yield* Effect.logError("a sign-in was not copied from the identity provider")

    return yield* Effect.fail(new ExternalProviderUnavailable({}))
  })

  const requireFor = Effect.fnUntraced(function* (principal: Principal, rule: Rule) {
    const { tenantId, trustedNetworks } = rule
    const chosen = yield* isChosen(rule, principal.userAccountId)

    if (!chosen && trustedNetworks.length === 0) return

    const { providerSessionId, secondFactor, trusted } = yield* signInOf(
      principal.signInId,
      trustedNetworks,
    )

    if (secondFactor || (trusted && !chosen)) return

    const issuerUrl = principal.externalIssuer ?? ""

    return yield* Effect.fail(new SecondFactorRequired({ tenantId, issuerUrl, providerSessionId }))
  })

  const require = Effect.fn("SecondFactorService.require")(function* ({
    principal,
    tenantId,
  }: Parameters<SecondFactorService["require"]>[0]) {
    // The emergency issuer always asks for a security key (ADR-0239).
    if (principal.authentication !== "external") return

    const rule = yield* ruleOf(tenantId)

    if (rule?.secondFactor === "some") yield* requireFor(principal, rule)
  })

  return { require } satisfies SecondFactorService
})

export const SecondFactorLive = Layer.effect(SecondFactorService, makeSecondFactorService)

/** For tests of something else: nobody needs a second factor. */
export const SecondFactorNotRequired = Layer.succeed(SecondFactorService, {
  require: () => Effect.void,
})
