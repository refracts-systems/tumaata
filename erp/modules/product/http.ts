// HTTP adapter for this module (ADR-0094). Only the composition root imports this file.
import * as Effect from "effect/Effect"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiGroup from "effect/http-api/HttpApiGroup"
import * as HttpApiSchema from "effect/http-api/HttpApiSchema"
import * as Schema from "effect/Schema"

import {
  documentListEndpoints,
  documentListOperations,
} from "../../../framework/modules/list-filters/mod.ts"
import {
  CustomFieldDefinition,
  ChangeOptionsPayload,
  CustomFieldFiltersParameter,
  CustomFieldKey,
  CustomFieldValues,
  DefineFieldPayload,
  ReferencedDocument,
  ReferenceLabels,
  CustomFieldsJsonSchema,
  CustomFieldUsage,
} from "../../../framework/modules/custom-fields/mod.ts"
import {
  ApiErrors,
  BaseApiErrorPolicy,
  BearerAuth,
  ForPeople,
  CurrentPrincipal,
  apiErrorMapping,
  moduleApi,
  ReadLimit,
  ShortString,
  TenantHeaders,
  Uuid,
} from "../../../framework/modules/http/mod.ts"
import {
  ChangeProductInput,
  Product,
  ProductChange,
  ProductFields,
  ProductService,
  ProductType,
  UnitOfMeasure,
  ProductList,
  ProductPage,
} from "./mod.ts"

export const ProductHttpGroup = HttpApiGroup.make("Product").add(
  ...documentListEndpoints(
    { one: "ListedProduct", many: "ListedProducts", page: ProductPage },
    "/product/product-list",
  ),
  HttpApiEndpoint.get("listProducts", "/product/products", {
    headers: TenantHeaders,
    query: {
      search: Schema.optionalKey(ShortString),
      /** Exact values of custom fields, as a JSON object by field key. */
      fields: Schema.optionalKey(CustomFieldFiltersParameter),
      category: Schema.optionalKey(ShortString),
      afterCode: Schema.optionalKey(ShortString),
      type: Schema.optionalKey(ProductType),
      limit: ReadLimit,
    },
    success: Schema.Array(Product),
    error: ApiErrors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.get("listProductCategories", "/product/categories", {
    headers: TenantHeaders,
    success: Schema.Array(Schema.String),
    error: ApiErrors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.get("getProduct", "/product/products/:id", {
    params: { id: Uuid },
    headers: TenantHeaders,
    success: Product,
    error: ApiErrors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.post("createProduct", "/product/products", {
    headers: TenantHeaders,
    payload: Schema.Struct({
      code: ShortString,
      name: ShortString,
      type: ProductType,
      category: Schema.optionalKey(ShortString),
      unitOfMeasure: Schema.optionalKey(UnitOfMeasure),
    }),
    success: Product.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.post("changeProduct", "/product/products/:id/changes", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({
      name: ChangeProductInput.fields.name,
      category: ChangeProductInput.fields.category,
      active: ChangeProductInput.fields.active,
      reason: ChangeProductInput.fields.reason,
    }),
    success: Product,
    error: ApiErrors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.get("listProductChanges", "/product/products/:id/changes", {
    params: { id: Uuid },
    headers: TenantHeaders,
    success: Schema.Array(ProductChange),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listProductCustomFields", "/product/custom-fields", {
    headers: TenantHeaders,
    success: Schema.Array(CustomFieldDefinition),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("describeProductFields", "/product/custom-fields/schema", {
    headers: TenantHeaders,
    success: CustomFieldsJsonSchema,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("countProductFieldUsage", "/product/custom-fields/usage", {
    headers: TenantHeaders,
    success: Schema.Array(CustomFieldUsage),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("defineProductCustomField", "/product/custom-fields", {
    headers: TenantHeaders,
    payload: DefineFieldPayload,
    success: CustomFieldDefinition.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("changeProductFieldOptions", "/product/custom-fields/:key/options", {
    params: { key: CustomFieldKey },
    headers: TenantHeaders,
    payload: ChangeOptionsPayload,
    success: CustomFieldDefinition,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get(
    "getProductFieldReferences",
    "/product/products/:id/custom-fields/references",
    {
      params: { id: Uuid },
      headers: TenantHeaders,
      success: ReferenceLabels,
      error: ApiErrors,
    },
  ).middleware(BearerAuth),
  HttpApiEndpoint.get(
    "searchProductFieldCandidates",
    "/product/products/:id/custom-fields/:key/candidates",
    {
      params: { id: Uuid, key: CustomFieldKey },
      headers: TenantHeaders,
      query: { search: Schema.String.check(Schema.isMaxLength(200)) },
      success: Schema.Array(ReferencedDocument),
      error: ApiErrors,
    },
  ).middleware(BearerAuth),
  HttpApiEndpoint.get("getProductCustomFields", "/product/products/:id/custom-fields", {
    params: { id: Uuid },
    headers: TenantHeaders,
    success: CustomFieldValues,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("setProductCustomFields", "/product/products/:id/custom-fields", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({ values: CustomFieldValues }),
    success: CustomFieldValues,
    error: ApiErrors,
  }).middleware(BearerAuth),
)

const ProductHttpApi = moduleApi(ProductHttpGroup)

export const ProductHttpErrors = apiErrorMapping({
  ...BaseApiErrorPolicy,
  ProductAlreadyExists: "conflict",
  CustomFieldAlreadyDefined: "conflict",
  CustomFieldDocumentTypeNotReleased: "conflict",
  CustomFieldFilterTooBroad: "conflict",
  CustomFieldNotDefined: "conflict",
  CustomFieldReferenceNotReleased: "conflict",
  CustomFieldRequired: "conflict",
  CustomFieldValueInvalid: "conflict",
  ProductNotFound: "not_found",
})

export const ProductHttpHandlers = HttpApiBuilder.group(ProductHttpApi, "Product", (handlers) =>
  Effect.gen(function* () {
    const service = yield* ProductService
    const fields = yield* ProductFields

    const productList = documentListOperations(yield* ProductList)

    return handlers
      .handle("listListedProducts", productList.list)
      .handle("describeListedProductFilters", productList.describe)
      .handle("countListedProducts", productList.count)
      .handle("countListedProductValues", productList.countValues)
      .handle(
        "listProducts",
        Effect.fn("Http.Product.listProducts")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* ProductHttpErrors.apiEffect(
            Effect.gen(function* () {
              const { fields: filters, ...listed } = query
              const scope = { principal, tenantId: headers["x-tenant-id"] }

              const ids =
                filters === undefined
                  ? undefined
                  : yield* fields.filterDocuments({ ...scope, filters })

              return yield* service.listProducts({
                ...scope,
                ...listed,
                ...(ids === undefined ? undefined : { ids }),
              })
            }),
          )
        }),
      )
      .handle(
        "listProductCategories",
        Effect.fn("Http.Product.listProductCategories")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* ProductHttpErrors.apiEffect(
            service.listCategories({ principal, tenantId: headers["x-tenant-id"] }),
          )
        }),
      )
      .handle(
        "getProduct",
        Effect.fn("Http.Product.getProduct")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* ProductHttpErrors.apiEffect(
            service.getProduct({
              principal,
              tenantId: headers["x-tenant-id"],
              productId: params.id,
            }),
          )
        }),
      )
      .handle(
        "createProduct",
        Effect.fn("Http.Product.createProduct")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* ProductHttpErrors.apiEffect(
            service.createProduct({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
      .handle(
        "changeProduct",
        Effect.fn("Http.Product.changeProduct")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* ProductHttpErrors.apiEffect(
            service.changeProduct({
              principal,
              tenantId: headers["x-tenant-id"],
              productId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "listProductChanges",
        Effect.fn("Http.Product.listProductChanges")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* ProductHttpErrors.apiEffect(
            service.listChanges({
              principal,
              tenantId: headers["x-tenant-id"],
              productId: params.id,
            }),
          )
        }),
      )
      .handle(
        "listProductCustomFields",
        Effect.fn("Http.Product.listProductCustomFields")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* ProductHttpErrors.apiEffect(
            fields.listFields({ principal, tenantId: headers["x-tenant-id"] }),
          )
        }),
      )
      .handle(
        "describeProductFields",
        Effect.fn("Http.Product.describeProductFields")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* ProductHttpErrors.apiEffect(
            fields.describeFields({ principal, tenantId: headers["x-tenant-id"] }),
          )
        }),
      )
      .handle(
        "countProductFieldUsage",
        Effect.fn("Http.Product.countProductFieldUsage")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* ProductHttpErrors.apiEffect(
            fields.countUsage({ principal, tenantId: headers["x-tenant-id"] }),
          )
        }),
      )
      .handle(
        "defineProductCustomField",
        Effect.fn("Http.Product.defineProductCustomField")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* ProductHttpErrors.apiEffect(
            fields.defineField({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
      .handle(
        "changeProductFieldOptions",
        Effect.fn("Http.Product.changeProductFieldOptions")(function* ({
          headers,
          params,
          payload,
        }) {
          const principal = yield* CurrentPrincipal

          return yield* ProductHttpErrors.apiEffect(
            fields.changeOptions({
              principal,
              tenantId: headers["x-tenant-id"],
              key: params.key,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "getProductFieldReferences",
        Effect.fn("Http.Product.getProductFieldReferences")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* ProductHttpErrors.apiEffect(
            fields.getReferences({
              principal,
              tenantId: headers["x-tenant-id"],
              documentId: params.id,
            }),
          )
        }),
      )
      .handle(
        "searchProductFieldCandidates",
        Effect.fn("Http.Product.searchProductFieldCandidates")(function* ({
          headers,
          params,
          query,
        }) {
          const principal = yield* CurrentPrincipal

          return yield* ProductHttpErrors.apiEffect(
            fields.searchCandidates({
              principal,
              tenantId: headers["x-tenant-id"],
              documentId: params.id,
              key: params.key,
              ...query,
            }),
          )
        }),
      )
      .handle(
        "getProductCustomFields",
        Effect.fn("Http.Product.getProductCustomFields")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* ProductHttpErrors.apiEffect(
            fields.getValues({
              principal,
              tenantId: headers["x-tenant-id"],
              documentId: params.id,
            }),
          )
        }),
      )
      .handle(
        "setProductCustomFields",
        Effect.fn("Http.Product.setProductCustomFields")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* ProductHttpErrors.apiEffect(
            fields.setValues({
              principal,
              tenantId: headers["x-tenant-id"],
              documentId: params.id,
              values: payload.values,
            }),
          )
        }),
      )
  }),
)
