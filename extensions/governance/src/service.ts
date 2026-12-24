import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { Database } from "../../../framework/foundation/mod.ts"
import { AuthorizationService } from "../../../framework/modules/authorization/mod.ts"
import { NumberingService } from "../../../framework/modules/numbering/mod.ts"
import { GovernanceService } from "./contract.ts"
import { makeDecisions } from "./decisions.ts"
import { makeNotes } from "./notes.ts"
import { makeReadLog } from "./read-log.ts"

export const makeGovernanceService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const numbering = yield* NumberingService
  const reads = makeReadLog(database, authorization)

  return {
    ...makeDecisions(database, authorization, numbering, reads),
    ...makeNotes(database, authorization, reads),
    listReads: reads.listReads,
  } satisfies GovernanceService
})

export const GovernanceLive = Layer.effect(GovernanceService, makeGovernanceService)
