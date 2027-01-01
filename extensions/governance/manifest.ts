import { defineModule } from "../../framework/modules/module/mod.ts"
import { GovernanceCapabilities } from "./src/capabilities.ts"

export const GovernanceModule = defineModule({
  name: "governance",
  layer: "extensions",
  dependsOn: ["documents"],
  schemas: ["governance"],
  capabilities: GovernanceCapabilities,
  objects: [
    {
      type: "governance.decision",
      words: { id: "Keputusan", en: "Decision" },
      read: GovernanceCapabilities.decisionRead,
    },
  ],
  actions: [],
  events: [],
  consumes: [],
  http: ["Governance"],
  pages: [],
})
