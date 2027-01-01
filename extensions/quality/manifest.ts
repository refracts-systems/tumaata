import { defineModule } from "../../framework/modules/module/mod.ts"
import { QualityCapabilities } from "./src/capabilities.ts"

export const QualityModule = defineModule({
  name: "quality",
  layer: "extensions",
  dependsOn: ["documents", "inventory", "product", "situations"],
  schemas: ["quality"],
  capabilities: QualityCapabilities,
  objects: [
    {
      type: "quality.inspection",
      words: { id: "Pemeriksaan mutu", en: "Inspection" },
      read: QualityCapabilities.inspectionRead,
    },
    {
      type: "quality.inspection_release",
      words: { id: "Pelepasan hasil pemeriksaan", en: "Release after an inspection" },
      read: QualityCapabilities.inspectionRead,
    },
    {
      type: "quality.recall",
      words: { id: "Penarikan produk", en: "Recall" },
      read: QualityCapabilities.recallRead,
    },
  ],
  actions: [],
  events: [],
  consumes: [],
  http: ["Quality"],
  pages: [],
  adds: {
    capabilityLimits: {
      "quality.inspection.read": ["legal_entity", "warehouse"],
      "quality.inspection.perform": ["legal_entity", "warehouse"],
      "quality.inspection.release": ["legal_entity"],
    },
    roles: [
      {
        key: "quality_inspector",
        scope: "warehouse",
        versions: [
          [
            "inventory.stock.read",
            "inventory.stock_condition.inspect",
            "inventory.warehouse.read",
            "quality.inspection.perform",
            "quality.inspection.read",
          ],
        ],
      },
      {
        key: "quality_manager",
        scope: "legal_entity",
        versions: [
          [
            "approvals.request.read",
            "inventory.stock.read",
            "inventory.stock_condition.release",
            "quality.inspection.read",
            "quality.inspection.release",
          ],
        ],
      },
    ],
    situations: [
      {
        type: "recall_quiet",
        scope: "legal_entity",
        flow: "stock",
        nextStep: {
          targetType: "quality.recall",
          readCapability: "quality.recall.read",
          messageCode: "situations.next_step.open_recall",
        },
        words: {
          id: "Penarikan barang tidak bergerak",
          en: "Recall without news",
          definition:
            "Nobody recorded a contact with a customer about an open recall for a week. A recorded contact or closing the recall ends it.",
        },
      },
    ],
  },
})
