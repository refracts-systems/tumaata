import { GovernanceLive } from "./src/layers.ts"

/** What the composition root installs (ADR-0309). */
export const GovernanceRuntime = { services: GovernanceLive }
