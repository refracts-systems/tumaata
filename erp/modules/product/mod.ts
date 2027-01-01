export { ProductCategories, ProductCategoriesLive } from "./src/categories.ts"

export { ProductCapabilities } from "./src/capabilities.ts"

export { requireActiveProducts, ProductChangeFollower } from "./src/changes.ts"

export {
  ChangeProductInput,
  CreateProductInput,
  FindProductCodesInput,
  GetProductInput,
  ListCategoriesInput,
  ListProductsInput,
  Product,
  ProductChange,
  ProductService,
  ProductType,
  UnitOfMeasure,
} from "./src/contract.ts"

export type {
  Product as ProductRecord,
  ProductService as ProductServiceContract,
  ProductType as ProductTypeValue,
} from "./src/contract.ts"

export { ProductAlreadyExists, ProductInactive, ProductNotFound } from "./src/errors.ts"

export { makeProductService, makeProductTestLayer, ProductLive } from "./src/layers.ts"

export { ProductModule } from "./manifest.ts"

export { ProductFields, ProductFieldsLive } from "./src/custom-fields.ts"

export { productReferenceTarget } from "./src/reference-target.ts"

export { ProductList, ProductListLive, ProductPage } from "./src/list.ts"

export { productListViews } from "./src/list-views.ts"
