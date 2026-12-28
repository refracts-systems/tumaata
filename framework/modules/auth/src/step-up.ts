import { and, eq, gt, lt } from "drizzle-orm"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Digest from "effect/crypto/Digest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"

import { stepUps } from "../../../../db/schema/auth.ts"
import { Database, type DatabaseFailure } from "../../../foundation/mod.ts"
import type { Principal } from "./contract.ts"
import {
  type ExternalProviderUnavailable,
  type InvalidExternalAssertion,
  StepUpProofRejected,
  StepUpRequired,
} from "./errors.ts"

/** How long one strong sign-in opens sensitive actions (ADR-0169 decision 9). */
const FreshMillis = 5 * 60_000

/** How far the clock of the issuer may run ahead. */
const SkewMillis = 60_000

/** What an issuer says about one sign-in, after its signature and audience were checked. */
export type SignInProof = {
  readonly issuer: string
  readonly subject: string
  readonly authenticatedAt: Date
  readonly multiFactor: boolean
}

export interface SignInProofReader {
  /** Whether this deployment asks for a fresh sign-in at all. */
  readonly required: boolean
  readonly read: (
    idToken: string,
  ) => Effect.Effect<SignInProof, InvalidExternalAssertion | ExternalProviderUnavailable>
}

/** Reads the ID token of a trusted issuer; absent when nobody signs in through one. */
export const SignInProofReader = Context.Service<SignInProofReader>("tumaata/SignInProofReader")

export interface StepUpService {
  /** Opens sensitive actions for this access token, from the ID token of a fresh sign-in. */
  readonly prove: (input: {
    readonly principal: Principal
    readonly token: string
    readonly idToken: string
  }) => Effect.Effect<
    { readonly validUntil: string },
    StepUpProofRejected | InvalidExternalAssertion | ExternalProviderUnavailable | DatabaseFailure
  >
  /** Refuses a sensitive action unless this access token proved a fresh sign-in. */
  readonly require: (input: {
    readonly principal: Principal
    readonly token: string
  }) => Effect.Effect<void, StepUpRequired | DatabaseFailure>
}

export const StepUpService = Context.Service<StepUpService>("tumaata/StepUpService")

export const makeStepUpService = Effect.gen(function* () {
  const database = yield* Database
  const digest = yield* Digest.Digest
  const reader = yield* Effect.serviceOption(SignInProofReader)

  const hash = (token: string) => digest.digestHex(Digest.sha256, new TextEncoder().encode(token))

  const prove = Effect.fn("StepUpService.prove")(function* ({
    principal,
    token,
    idToken,
  }: Parameters<StepUpService["prove"]>[0]) {
    const reject = (reason: StepUpProofRejected["reason"]) =>
      Effect.fail(new StepUpProofRejected({ reason }))

    if (Option.isNone(reader)) return yield* reject("not_supported")

    const proof = yield* reader.value.read(idToken)
    const now = yield* Clock.currentTimeMillis
    const signedInAt = proof.authenticatedAt.getTime()

    if (proof.issuer !== principal.externalIssuer || proof.subject !== principal.externalSubject) {
      return yield* reject("other_person")
    }

    if (!proof.multiFactor) return yield* reject("single_factor")

    if (signedInAt <= now - FreshMillis || signedInAt > now + SkewMillis) {
      return yield* reject("not_fresh")
    }

    const tokenHash = yield* hash(token)
    const { authenticatedAt } = proof

    yield* database.query(
      (db) =>
        db
          .insert(stepUps)
          .values({ tokenHash, userAccountId: principal.userAccountId, authenticatedAt })
          .onConflictDoUpdate({ target: stepUps.tokenHash, set: { authenticatedAt } }),
      "auth.step_up.prove",
    )

    // A proof is worth nothing once it is old, so whoever writes one clears the others away.
    yield* database.query(
      (db) =>
        db.delete(stepUps).where(lt(stepUps.authenticatedAt, new Date(now - 2 * FreshMillis))),
      "auth.step_up.clear",
    )

    return { validUntil: new Date(signedInAt + FreshMillis).toISOString() }
  })

  const require = Effect.fn("StepUpService.require")(function* ({
    principal,
    token,
  }: Parameters<StepUpService["require"]>[0]) {
    if (Option.isNone(reader) || !reader.value.required) return

    const tokenHash = yield* hash(token)
    const now = yield* Clock.currentTimeMillis

    const fresh = yield* database.query(
      (db) =>
        db
          .select({ tokenHash: stepUps.tokenHash })
          .from(stepUps)
          .where(
            and(
              eq(stepUps.tokenHash, tokenHash),
              eq(stepUps.userAccountId, principal.userAccountId),
              gt(stepUps.authenticatedAt, new Date(now - FreshMillis)),
            ),
          ),
      "auth.step_up.require",
    )

    if (fresh.length === 0) return yield* Effect.fail(new StepUpRequired({}))
  })

  return { prove, require } satisfies StepUpService
})

export const StepUpLive = Layer.effect(StepUpService, makeStepUpService)

/** For tests of something else: no action asks for a fresh sign-in. */
export const StepUpNotRequired = Layer.succeed(StepUpService, {
  prove: () => Effect.fail(new StepUpProofRejected({ reason: "not_supported" })),
  require: () => Effect.void,
})
