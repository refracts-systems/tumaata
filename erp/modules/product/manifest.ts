import { defineModule } from "../../../framework/modules/module/mod.ts"
import { ProductCapabilities } from "./src/capabilities.ts"

export const ProductModule = defineModule({
  name: "product",
  layer: "erp",
  dependsOn: [],
  schemas: ["product"],
  capabilities: ProductCapabilities,
  objects: [
    {
      type: "product.product",
      words: { id: "Produk", en: "Product" },
      read: ProductCapabilities.productRead,
    },
  ],
  actions: [],
  events: [],
  consumes: [],
  http: ["Product"],
  extensionPoints: [
    { kind: "custom-fields", documentType: "product.product" },
    { kind: "reference", documentType: "product.product" },
  ],
  pages: ["/product", "/product/:id"],
})
