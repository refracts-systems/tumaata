import { defineModule } from "../../../framework/modules/module/mod.ts"
import { ApplicationReportsCapabilities } from "./src/capabilities.ts"

export const ApplicationReportsModule = defineModule({
  name: "application_reports",
  layer: "erp",
  dependsOn: ["documents", "situations"],
  schemas: ["application_reports"],
  capabilities: ApplicationReportsCapabilities,
  objects: [
    {
      type: "application_reports.report",
      words: { id: "Laporan aplikasi", en: "Application report" },
      read: ApplicationReportsCapabilities.reportRead,
    },
  ],
  actions: [],
  events: [],
  consumes: [],
  http: ["ApplicationReports"],
  pages: [],
})
