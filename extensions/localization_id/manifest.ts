import { defineModule } from "../../framework/modules/module/mod.ts"
import { LocalizationIdCapabilities } from "./src/capabilities.ts"

export const LocalizationIdModule = defineModule({
  name: "localization_id",
  layer: "extensions",
  dependsOn: ["accounting", "billing", "party", "product", "sales", "settlement", "tax"],
  schemas: ["localization_id"],
  capabilities: LocalizationIdCapabilities,
  objects: [
    {
      type: "localization_id.withholding",
      words: { id: "Pemotongan pajak", en: "Withholding" },
      read: LocalizationIdCapabilities.withholdingRead,
    },
    {
      type: "localization_id.withholding_cancellation",
      words: { id: "Pembatalan pemotongan pajak", en: "Cancelled withholding" },
      read: LocalizationIdCapabilities.withholdingRead,
    },
  ],
  actions: [],
  events: [],
  consumes: [],
  http: ["LocalizationId"],
  pages: [],
  adds: {
    capabilityLimits: {
      "localization_id.tax_invoice.read": ["legal_entity"],
      "localization_id.tax_invoice.export": ["legal_entity"],
      "localization_id.withholding.read": ["legal_entity"],
      "localization_id.withholding.record": ["legal_entity"],
    },
    roleCapabilities: [
      {
        role: "receivables",
        version: 2,
        capabilities: ["localization_id.tax_invoice.export", "localization_id.tax_invoice.read"],
      },
      {
        role: "payables",
        version: 2,
        capabilities: ["localization_id.withholding.read", "localization_id.withholding.record"],
      },
    ],
  },
})
