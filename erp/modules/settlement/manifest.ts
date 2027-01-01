import { defineModule } from "../../../framework/modules/module/mod.ts"
import { SettlementCapabilities } from "./src/capabilities.ts"

export const SettlementModule = defineModule({
  name: "settlement",
  layer: "erp",
  dependsOn: ["accounting", "billing", "party", "procurement", "sales"],
  schemas: ["settlement"],
  capabilities: SettlementCapabilities,
  objects: [
    {
      type: "settlement.payment",
      words: { id: "Pembayaran", en: "Payment" },
      read: SettlementCapabilities.reportRead,
    },
    {
      type: "settlement.payment_reversal",
      words: { id: "Pembatalan pembayaran", en: "Payment reversal" },
      read: SettlementCapabilities.reportRead,
    },
    {
      type: "settlement.allocation_release",
      words: { id: "Pelepasan alokasi", en: "Release of an allocation" },
      read: SettlementCapabilities.reportRead,
    },
    {
      type: "settlement.advance_use",
      words: { id: "Pemakaian uang muka", en: "Use of an advance" },
      read: SettlementCapabilities.reportRead,
    },
    {
      type: "settlement.cash_close",
      words: { id: "Tutup kas", en: "Cash close" },
      read: SettlementCapabilities.reportRead,
    },
  ],
  actions: [],
  events: [],
  consumes: [],
  http: ["Settlement"],
  pages: ["/settlement", "/settlement/:id"],
})
