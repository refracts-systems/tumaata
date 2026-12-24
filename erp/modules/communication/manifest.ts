import { defineModule } from "../../../framework/modules/module/mod.ts"
import { CommunicationCapabilities } from "./src/capabilities.ts"

export const CommunicationModule = defineModule({
  name: "communication",
  layer: "erp",
  dependsOn: [
    "accounting",
    "billing",
    "party",
    "process",
    "procurement",
    "settlement",
    "situations",
  ],
  schemas: ["communication"],
  capabilities: CommunicationCapabilities,
  actions: [],
  events: [],
  consumes: ["situations.situation.escalated"],
  http: ["Communication"],
  pages: [],
})
