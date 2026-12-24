import { defineModule } from "../../framework/modules/module/mod.ts"
import { GovernanceCapabilities } from "./src/capabilities.ts"

export const GovernanceModule = defineModule({
  name: "governance",
  layer: "extensions",
  dependsOn: [],
  schemas: ["governance"],
  capabilities: GovernanceCapabilities,
  actions: [],
  events: [],
  consumes: [],
  http: ["Governance"],
  pages: [],
})
