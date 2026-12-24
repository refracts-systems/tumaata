import { defineModule } from "../../framework/modules/module/mod.ts"
import { QualityCapabilities } from "./src/capabilities.ts"

export const QualityModule = defineModule({
  name: "quality",
  layer: "extensions",
  dependsOn: ["inventory", "product"],
  schemas: ["quality"],
  capabilities: QualityCapabilities,
  actions: [],
  events: [],
  consumes: [],
  http: ["Quality"],
  pages: [],
})
