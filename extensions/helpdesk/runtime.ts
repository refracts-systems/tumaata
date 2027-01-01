import * as Layer from "effect/Layer"

import { HelpdeskCapabilities } from "./src/capabilities.ts"
import { HelpdeskLive } from "./src/layers.ts"
import { TicketMemberWorkLive } from "./src/member-work.ts"
import { TicketObjectsLive } from "./src/objects.ts"
import { TicketSituationSourcesLive } from "./src/situation-sources.ts"

/** What the composition root installs (ADR-0309). */
export const HelpdeskRuntime = {
  services: HelpdeskLive,
  contributions: Layer.mergeAll(
    TicketMemberWorkLive,
    TicketObjectsLive,
    TicketSituationSourcesLive,
  ),
  ruleReaders: { "helpdesk.service_target": HelpdeskCapabilities.ticketRead },
  situationsWorker: [HelpdeskCapabilities.ticketRead],
}
