import * as Docker from "@alchemy.run/docker"
import * as Effect from "effect/Effect"

import { ReadProofApi } from "./read-proof-model.ts"
import PilotLive from "./pilot-host.v5.ts"
import { serviceProps } from "./pilot-host.ts"

/** Serves the read proof model's Api. */
export default class PilotService extends Docker.Service<PilotService>()(
  "PilotService",
  serviceProps(import.meta.url),
  Effect.gen(function* () {
    const api = yield* ReadProofApi

    return { fetch: api.fetch }
  }).pipe(Effect.provide(PilotLive)),
) {}
