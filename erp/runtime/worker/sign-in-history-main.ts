import "../../../tooling/load-env.ts"
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as Effect from "effect/Effect"
import postgres from "postgres"

import { isMain } from "../../../tooling/entrypoint.ts"
import { zitadelSignInReader } from "../authentication/zitadel.ts"
import { readRuntimeConfiguration, type TumaataRuntimeConfiguration } from "../config.ts"
import { collectSignInsOnce, signInHistoryLayers, signInHistoryStart } from "./sign-in-history.ts"

/** Copies the sign-ins of the provider at an interval; one failed pass is reported and the next still runs. */
const startSignInHistory = (
  url: string,
  issuer: { readonly issuerUrl: string; readonly clientId: string },
  key: string,
  configuration: TumaataRuntimeConfiguration,
  intervalMs = 60_000,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const client = postgres(url, { max: 1 })
      yield* Effect.addFinalizer(() => Effect.promise(() => client.end()))

      const readSignIns = zitadelSignInReader(issuer, key)

      yield* Effect.gen(function* () {
        let since = yield* signInHistoryStart

        while (true) {
          since = yield* collectSignInsOnce(issuer.issuerUrl, readSignIns, since).pipe(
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
 * Runs the copy of the sign-in history as its own process (ADR-0242). It alone has the key that reads
 * the events of ZITADEL: they hold password hashes, so the API does not get it.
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
