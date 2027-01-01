import { defineModule } from "../../../framework/modules/module/mod.ts"
import { PartyCapabilities } from "./src/capabilities.ts"
import { PartyTypedActionCatalog, PartyTypedEventCatalog } from "./src/catalog.ts"

export const PartyModule = defineModule({
  name: "party",
  layer: "erp",
  dependsOn: [],
  schemas: ["party"],
  capabilities: PartyCapabilities,
  objects: [
    { type: "party.party", words: { id: "Pihak", en: "Party" }, read: PartyCapabilities.partyRead },
    {
      type: "party.supplier",
      words: { id: "Pemasok", en: "Supplier" },
      read: PartyCapabilities.partyRelationshipRead,
    },
  ],
  actions: PartyTypedActionCatalog,
  events: PartyTypedEventCatalog,
  consumes: [],
  http: ["Parties"],
  extensionPoints: [{ kind: "reference", documentType: "party.party" }],
  pages: ["/parties", "/parties/:id"],
})
