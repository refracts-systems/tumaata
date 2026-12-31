import { defineModule } from "../../../framework/modules/module/mod.ts"

export const DocumentsModule = defineModule({
  name: "documents",
  layer: "erp",
  dependsOn: [
    "accounting",
    "billing",
    "inventory",
    "party",
    "procurement",
    "product",
    "sales",
    "settlement",
  ],
  schemas: [],
  capabilities: {},
  actions: [],
  events: [],
  consumes: [],
  http: ["Documents"],
  pages: [],
})
