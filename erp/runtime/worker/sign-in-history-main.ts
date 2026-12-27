import "../../../tooling/load-env.ts"
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as Effect from "effect/Effect"
import postgres from "postgres"

import { isMain } from "../../../tooling/entrypoint.ts"
import { zitadelAccountLocks, zitadelSignInReader } from "../authentication/zitadel.ts"
import { readRuntimeConfiguration, type TumaataRuntimeConfiguration } from "../config.ts"
import {
  collectSignInsOnce,
  guardAccountsOnce,
  signInHistoryLayers,
  signInHistoryStart,
} from "./sign-in-history.ts"

/** A pause of a minute should end after a minute, and the API waits for a sign-in to be copied. */
const passMs = 2_000

/** So many events are remembered as read; more than that, and the last minutes are read again. */
const rememberedEvents = 50_000

/** Copies the sign-ins of the provider at an interval; one failed pass is reported and the next still runs. */
const startSignInHistory = (
  url: string,
  issuer: { readonly issuerUrl: string; readonly clientId: string },
  key: string,
  configuration: TumaataRuntimeConfiguration,
  intervalMs = passMs,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const client = postgres(url, { max: 1 })
      yield* Effect.addFinalizer(() => Effect.promise(() => client.end()))

      const readSignIns = zitadelSignInReader(issuer, key)
      const locks = zitadelAccountLocks(issuer.issuerUrl, key)
      const seen = new Set<string>()

      yield* Effect.gen(function* () {
        let since = yield* signInHistoryStart

        while (true) {
          if (seen.size > rememberedEvents) seen.clear()
          since = yield* collectSignInsOnce(issuer.issuerUrl, readSignIns, since, seen).pipe(
            Effect.tap(() => guardAccountsOnce(locks, new Date())),
            Effect.catch((error) =>
              Effect.as(Effect.logError("sign-in history pass failed", error._tag), since),
            ),
          )
          yield* Effect.sleep(intervalMs)
        }
      }).pipe(Effect.provide(signInHistoryLayers(client, configuration)))
    }),
  )

/**
 * Runs the copy of the sign-in history as its own process (ADR-0242), which also pauses and opens
 * accounts (ADR-0244). It alone has the key that reads the events of ZITADEL and changes its users: they
 * hold password hashes, so the API does not get it.
 */
if (isMain(import.meta.url)) {
  const url = process.env["DATABASE_URL"]
  const key = process.env["TUMAATA_ZITADEL_HISTORY_KEY"]?.trim()

  Effect.gen(function* () {
    const configuration = yield* readRuntimeConfiguration()
    const { authentication } = configuration

    if (!url || !key || authentication.profile !== "oidc") {
      console.error(
        "DATABASE_URL, TUMAATA_ZITADEL_HISTORY_KEY, and TUMAATA_AUTH_PROFILE=oidc are required",
      )

      return process.exit(1)
    }

    yield* startSignInHistory(url, authentication, key, configuration)
  }).pipe(NodeRuntime.runMain)
}
