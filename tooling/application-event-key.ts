import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"

import { makeWebhookKey } from "../framework/modules/integrations/mod.ts"

/** Writes a new pair of keys to the screen, and nowhere else (ADR-0312). */
Effect.gen(function* () {
  const { secret, publicKey } = yield* makeWebhookKey

  yield* Console.log(`TUMAATA_APPLICATION_EVENTS_PUBLIC_KEYS=${publicKey}
TUMAATA_APPLICATION_EVENTS_SECRET_KEYS=${Redacted.value(secret)}`)
}).pipe(NodeRuntime.runMain)
