import { GovernanceLive } from "./src/layers.ts"
import { DecisionObjectsLive } from "./src/objects.ts"

/** What the composition root installs (ADR-0309). */
export const GovernanceRuntime = { services: GovernanceLive, contributions: DecisionObjectsLive }
