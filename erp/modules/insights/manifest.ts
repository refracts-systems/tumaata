import { defineModule } from "../../../framework/modules/module/mod.ts"
import { InsightsCapabilities } from "./src/capabilities.ts"

export const InsightsModule = defineModule({
  name: "insights",
  layer: "erp",
  dependsOn: ["accounting", "billing", "party", "sales", "settlement"],
  schemas: ["insights"],
  capabilities: InsightsCapabilities,
  actions: [],
  events: [],
  consumes: [],
  http: ["Insights"],
  pages: [],
})
