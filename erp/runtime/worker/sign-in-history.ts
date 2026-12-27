import * as Effect from "effect/Effect"
import type { Sql } from "postgres"
import * as Layer from "effect/Layer"

import type { ExternalProviderUnavailable } from "../../../framework/modules/auth/mod.ts"
import {
  signInHistoryDays,
  SignInRecorder,
  SignInRecorderLive,
} from "../../../framework/modules/authorization/mod.ts"
import { UserAccountService } from "../../../framework/modules/identity/mod.ts"
import { PostgresDatabaseLive } from "../../../framework/platform/mod.ts"
import type { ZitadelSignIn } from "../authentication/zitadel.ts"
import type { TumaataRuntimeConfiguration } from "../config.ts"
import { serviceLayers } from "../layers.ts"

/** Reads a page of sign-ins after an instant. */
export type ReadSignIns = (
  after: Date,
) => Effect.Effect<
  { readonly signIns: ReadonlyArray<ZitadelSignIn>; readonly next: Date | undefined },
  ExternalProviderUnavailable
>

/** Each pass reads this much again, because the provider can finish an earlier event later. */
const overlapMs = 300_000

const dayMs = 86_400_000

/**
 * Copies what happened after an instant into the history, and returns the instant for the next pass.
 * An event is recorded once, so a repeated pass or a second process changes nothing.
 */
export const collectSignInsOnce = Effect.fn("SignInHistory.collectOnce")(function* (
  issuerUrl: string,
  readSignIns: ReadSignIns,
  since: Date,
) {
  const accounts = yield* UserAccountService
  const recorder = yield* SignInRecorder
  const startedAt = Date.now()
  let after = since

  while (true) {
    const { signIns, next } = yield* readSignIns(after)

    const accountIds = new Map(
      yield* Effect.forEach(new Set(signIns.map(({ subject }) => subject)), (subject) =>
        accounts.resolveExternalSubject({ issuer: issuerUrl, subject }).pipe(
          Effect.map(({ id }) => [subject, id] as const),
          // Somebody that tumaata does not know is not recorded.
          Effect.catchTag("ExternalSubjectNotFound", () =>
            Effect.succeed([subject, undefined] as const),
          ),
        ),
      ),
    )

    yield* recorder.record(
      signIns.flatMap(({ subject, ...event }) => {
        const userAccountId = accountIds.get(subject)

        return userAccountId === undefined ? [] : [{ ...event, userAccountId }]
      }),
    )

    if (next === undefined) break

    // Events of one instant can lie on both sides of a page; a page full of them must still end.
    after = new Date(Math.max(next.getTime() - 1, after.getTime() + 1))
  }

  yield* recorder.removeOld

  return new Date(startedAt - overlapMs)
})

/** Where a process starts: at the newest event it has, or as far back as the history goes. */
export const signInHistoryStart = Effect.gen(function* () {
  const { newest } = yield* SignInRecorder
  const last = yield* newest

  return new Date(
    last === null ? Date.now() - signInHistoryDays * dayMs : last.getTime() - overlapMs,
  )
})

export const signInHistoryLayers = (client: Sql, configuration: TumaataRuntimeConfiguration) =>
  Layer.merge(
    serviceLayers(client, configuration),
    SignInRecorderLive.pipe(Layer.provide(PostgresDatabaseLive(client))),
  )
