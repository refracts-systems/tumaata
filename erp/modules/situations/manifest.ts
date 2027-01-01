import { defineModule } from "../../../framework/modules/module/mod.ts"
import { SituationsCapabilities } from "./src/capabilities.ts"
import { SituationsTypedEventCatalog } from "./src/events.ts"

export const SituationsModule = defineModule({
  name: "situations",
  layer: "erp",
  dependsOn: ["billing", "process", "settlement"],
  schemas: ["situations"],
  capabilities: SituationsCapabilities,
  objects: [
    {
      type: "situations.situation",
      words: { id: "Situasi", en: "Situation" },
      read: SituationsCapabilities.situationRead,
    },
  ],
  actions: [],
  events: SituationsTypedEventCatalog,
  consumes: [],
  http: ["Situations"],
  pages: [],
})
