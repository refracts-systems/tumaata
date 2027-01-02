import { and, eq, isNull, sql } from "drizzle-orm"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import {
  applicationConsents,
  applications,
  tenantMemberships,
} from "../../../../db/schema/authorization.ts"
import { Database, Uuid } from "../../../foundation/mod.ts"
import {
  ApplicationAdmission,
  importSigningKey,
  InvalidSessionToken,
  isSignedBy,
  readUnverified,
  type UnverifiedToken,
} from "../../auth/mod.ts"
import { type ApplicationKey, ApplicationManifest } from "./application-contract.ts"
import { consentInForce } from "./application-grants.ts"
import { currentDay } from "./effective-grants.ts"

/** What the header of a token says, so that no other token is taken for one (RFC 8725, section 3.11). */
const TokenType = "tumaata-application+jwt"

/** A token that leaks opens the API for this long at most. */
const LongestSeconds = 300

/** How far the clocks of two servers may be apart. */
const SkewSeconds = 60

const Header = Schema.Struct({ kid: Schema.String, alg: Schema.String })

const Claims = Schema.Struct({
  iss: Uuid,
  /** The person it acts for, who agreed to that; without it, it acts in its own name (ADR-0316). */
  sub: Schema.optionalKey(Uuid),
  aud: Schema.Literal("tumaata"),
  iat: Schema.Int,
  exp: Schema.Int,
})

const algorithmOf = Match.type<Pick<ApplicationKey, "kty">>().pipe(
  Match.when({ kty: "OKP" }, () => "EdDSA" as const),
  Match.when({ kty: "EC" }, () => "ES256" as const),
  Match.when({ kty: "AKP" }, () => "ML-DSA-65" as const),
  Match.exhaustive,
)

const readToken = Option.liftThrowable(readUnverified)
const decodeManifest = Schema.decodeUnknownOption(ApplicationManifest)

/** What a token says, when its times hold now. */
const readClaims = ({ header, payload }: UnverifiedToken, now: number) =>
  Option.all({
    header: Schema.decodeUnknownOption(Header)(header),
    claims: Schema.decodeUnknownOption(Claims)(payload),
  }).pipe(
    Option.filter(
      ({ claims: { iat, exp } }) =>
        iat <= now + SkewSeconds && exp > now && exp > iat && exp - iat <= LongestSeconds,
    ),
  )

const isSigned = (token: UnverifiedToken, { d: _d, priv: _priv, ...key }: ApplicationKey) =>
  Effect.tryPromise(async () => {
    const algorithm = algorithmOf(key)

    return isSignedBy(token, await importSigningKey(key, algorithm), algorithm)
  }).pipe(Effect.orElseSucceed(() => false))

/**
 * Lets an application in by a short token that it signs itself (ADR-0311). tumaata keeps its public key and
 * reads it at each request, so a key that is gone opens nothing any more.
 */
export const makeApplicationAdmission = Effect.gen(function* () {
  const database = yield* Database
  const refuse = Effect.fail(new InvalidSessionToken({}))

  const installed = (applicationId: string) =>
    database
      .query(
        (db) =>
          db
            .select({ tenantId: applications.tenantId, manifest: applications.manifest })
            .from(applications)
            .where(and(eq(applications.id, applicationId), isNull(applications.removedAt))),
        "authorization.application.admit",
      )
      .pipe(Effect.map(([found]) => found))

  /** Refuses an application that acts for somebody who did not agree, or is no active member. */
  const requireConsent = Effect.fnUntraced(function* (
    tenantId: string,
    applicationId: string,
    userAccountId: string,
  ) {
    const [consent] = yield* database.query(
      (db) =>
        db
          .select({
            id: applicationConsents.id,
            usedToday: sql<boolean>`${applicationConsents.lastUsedOn} is not distinct from ${currentDay}`,
          })
          .from(applicationConsents)
          .innerJoin(
            tenantMemberships,
            and(
              eq(tenantMemberships.userAccountId, applicationConsents.userAccountId),
              eq(tenantMemberships.tenantId, applicationConsents.tenantId),
              eq(tenantMemberships.status, "active"),
            ),
          )
          .where(consentInForce(tenantId, applicationId, userAccountId)),
      "authorization.application.consent",
    )

    if (consent === undefined) return yield* refuse

    if (!consent.usedToday) {
      yield* database.query(
        (db) =>
          db
            .update(applicationConsents)
            .set({ lastUsedOn: currentDay })
            .where(eq(applicationConsents.id, consent.id)),
        "authorization.application.consent.use",
      )
    }
  })

  const admitToken = Effect.fn("ApplicationAdmission.admit")(function* (token: UnverifiedToken) {
    const now = Math.floor((yield* Clock.currentTimeMillis) / 1_000)
    const said = Option.getOrUndefined(readClaims(token, now))

    if (said === undefined) return yield* refuse

    const { header, claims } = said
    const found = yield* installed(claims.iss)
    const manifest = Option.getOrUndefined(decodeManifest(found?.manifest))
    const key = manifest?.keys.find(({ kid }) => kid === header.kid)

    // The key says which algorithm it is for; the token only has to agree.
    if (found === undefined || key === undefined || algorithmOf(key) !== header.alg) {
      return yield* refuse
    }

    if (!(yield* isSigned(token, key))) return yield* refuse

    const { iss: applicationId, sub: userAccountId, iat: issuedAt } = claims
    const { tenantId } = found

    if (userAccountId === undefined) return { applicationId, tenantId }

    yield* requireConsent(tenantId, applicationId, userAccountId)

    return { applicationId, tenantId, person: { userAccountId, issuedAt } }
  })

  return {
    admit: (token) =>
      readToken(token).pipe(
        Option.filter(({ header }) => header.typ === TokenType),
        Option.map(admitToken),
        Option.getOrUndefined,
      ),
  } satisfies ApplicationAdmission
})

export const ApplicationAdmissionLive = Layer.effect(ApplicationAdmission, makeApplicationAdmission)
