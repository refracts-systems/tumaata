import { defineModule } from "../../../framework/modules/module/mod.ts"
import { CommunicationCapabilities } from "./src/capabilities.ts"

export const CommunicationModule = defineModule({
  name: "communication",
  layer: "erp",
  dependsOn: ["billing", "party", "process", "procurement", "situations"],
  schemas: ["communication"],
  capabilities: CommunicationCapabilities,
  actions: [],
  events: [],
  consumes: ["procurement.purchase_order.confirmed", "situations.situation.escalated"],
  http: ["Communication"],
  pages: [],
})
