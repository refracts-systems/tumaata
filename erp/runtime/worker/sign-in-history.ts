import * as Effect from "effect/Effect"
import type { Sql } from "postgres"
import * as Layer from "effect/Layer"

import type { ExternalProviderUnavailable } from "../../../framework/modules/auth/mod.ts"
import {
  SignInGuard,
  SignInGuardLive,
  signInHistoryDays,
  SignInRecorder,
  SignInRecorderLive,
} from "../../../framework/modules/authorization/mod.ts"
import { UserAccountService } from "../../../framework/modules/identity/mod.ts"
import { PostgresDatabaseLive } from "../../../framework/platform/mod.ts"
import type { zitadelAccountLocks, ZitadelSignIn } from "../authentication/zitadel.ts"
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

const attemptKinds = {
  signed_in: "signed_in",
  password_failed: "failed",
  second_factor_failed: "failed",
  locked: "locked",
  unlocked: "unlocked",
} as const

/**
 * Copies what happened after an instant into the history and counts the failures, and returns the
 * instant for the next pass. An event is recorded once, so a repeated pass or a second process changes
 * nothing; `seen` only saves the work of reading the same minutes again.
 */
export const collectSignInsOnce = Effect.fn("SignInHistory.collectOnce")(function* (
  issuerUrl: string,
  readSignIns: ReadSignIns,
  since: Date,
  seen = new Set<string>(),
) {
  const guard = yield* SignInGuard
  const accounts = yield* UserAccountService
  const recorder = yield* SignInRecorder
  const startedAt = Date.now()
  let after = since

  while (true) {
    const { signIns: read, next } = yield* readSignIns(after)
    const signIns = read.filter(({ eventId }) => !seen.has(eventId))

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
      signIns.flatMap(({ subject, eventId, kind, occurredAt, elsewhere }) => {
        const userAccountId = accountIds.get(subject)

        return userAccountId === undefined || elsewhere
          ? []
          : [{ eventId, kind, occurredAt, userAccountId }]
      }),
    )
    yield* guard.observe(
      signIns.map(({ subject, eventId, kind, occurredAt, by }) => ({
        eventId,
        subject,
        userAccountId: accountIds.get(subject),
        kind: attemptKinds[kind],
        by,
        occurredAt,
      })),
      signIns.flatMap(({ session }) => (session === undefined ? [] : [session])),
    )

    for (const { eventId } of signIns) seen.add(eventId)

    if (next === undefined) break

    // Events of one instant can lie on both sides of a page; a page full of them must still end.
    after = new Date(Math.max(next.getTime() - 1, after.getTime() + 1))
  }

  yield* recorder.removeOld

  return new Date(startedAt - overlapMs)
})

/** Locks the accounts with too many failures, and opens those whose pause is over (ADR-0244). */
export const guardAccountsOnce = Effect.fn("SignInHistory.guardOnce")(function* (
  locks: ReturnType<typeof zitadelAccountLocks>,
  at: Date,
) {
  const guard = yield* SignInGuard
  const { lock, open } = yield* guard.due(at)

  // The event of the lock comes back with the next pass, and starts the pause.
  yield* Effect.forEach(lock, locks.lock)

  for (const subject of open) {
    yield* locks.open(subject)
    yield* guard.opened(subject, at)
  }
})

/** Where a process starts: at the newest event it has, or as far back as the history goes. */
export const signInHistoryStart = Effect.gen(function* () {
  const { newest } = yield* SignInRecorder
  const { knowsSignIns } = yield* SignInGuard
  const last = (yield* knowsSignIns) ? yield* newest : null

  return new Date(
    last === null ? Date.now() - signInHistoryDays * dayMs : last.getTime() - overlapMs,
  )
})

export const signInHistoryLayers = (client: Sql, configuration: TumaataRuntimeConfiguration) =>
  Layer.merge(
    serviceLayers(client, configuration),
    Layer.merge(SignInRecorderLive, SignInGuardLive).pipe(
      Layer.provide(PostgresDatabaseLive(client)),
    ),
  )
