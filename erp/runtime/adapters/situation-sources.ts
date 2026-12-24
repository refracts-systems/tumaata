import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { makeTicketSituationSources } from "../../../extensions/helpdesk/mod.ts"
import { SituationSources } from "../../modules/situations/mod.ts"
import { makeAccessSituationSources } from "./access-situation-sources.ts"

/** Every situation that Situations does not detect itself (ADR-0202). */
export const SituationSourcesLive = Layer.effect(
  SituationSources,
  Effect.map(Effect.all([makeAccessSituationSources, makeTicketSituationSources]), (sources) =>
    sources.flat(),
  ),
)
