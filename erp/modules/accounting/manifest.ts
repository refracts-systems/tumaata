import { defineModule } from "../../../framework/modules/module/mod.ts"
import { AccountingCapabilities } from "./src/capabilities.ts"
import { AccountingTypedActionCatalog, AccountingTypedEventCatalog } from "./src/catalog.ts"

export const AccountingModule = defineModule({
  name: "accounting",
  layer: "erp",
  dependsOn: ["sales"],
  schemas: ["accounting"],
  capabilities: AccountingCapabilities,
  objects: [
    {
      type: "accounting.account",
      words: { id: "Akun", en: "Account" },
      read: AccountingCapabilities.accountRead,
    },
    {
      type: "accounting.journal",
      words: { id: "Jurnal", en: "Journal entry" },
      read: AccountingCapabilities.journalRead,
    },
    {
      type: "accounting.opening_balance",
      words: { id: "Saldo awal", en: "Opening balance" },
      read: AccountingCapabilities.journalRead,
    },
    {
      type: "accounting.financial_operation",
      words: { id: "Operasi keuangan", en: "Financial operation" },
      read: AccountingCapabilities.financialEvidenceRead,
    },
  ],
  actions: AccountingTypedActionCatalog,
  events: AccountingTypedEventCatalog,
  consumes: [],
  http: ["Accounting"],
  pages: ["/accounting", "/accounting/:id"],
})
