import * as Docker from "@alchemy.run/docker"
import * as Effect from "effect/Effect"

import { ClaimProofApi } from "./claim-proof-model.ts"
import PilotLive from "./pilot-host.v4.ts"
import { serviceProps } from "./pilot-host.ts"

/** Serves the claim model's Api. */
export default class PilotService extends Docker.Service<PilotService>()(
  "PilotService",
  serviceProps(import.meta.url),
  Effect.gen(function* () {
    const api = yield* ClaimProofApi

    return { fetch: api.fetch }
  }).pipe(Effect.provide(PilotLive)),
) {}
