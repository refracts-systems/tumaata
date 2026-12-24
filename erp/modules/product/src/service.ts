import * as Effect from "effect/Effect"

import {
  AuthorizationService,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { ProductCapabilities } from "./capabilities.ts"
import {
  ChangeProductInput,
  CreateProductInput,
  FindProductCodesInput,
  GetProductInput,
  ListCategoriesInput,
  ListProductsInput,
  type ProductService,
} from "./contract.ts"
import { ProductNotFound } from "./errors.ts"
import type { ProductStore } from "./store.ts"
import type * as Schema from "effect/Schema"

export const makeProductServiceFromStore = <R>(
  storeEffect: Effect.Effect<ProductStore, never, R>,
) =>
  Effect.gen(function* () {
    const store = yield* storeEffect
    const authorization = yield* AuthorizationService
    const authorized = scopedCommand(authorization)

    const listProducts = Effect.fn("ProductService.listProducts")(function* (
      input: Schema.Codec.Encoded<typeof ListProductsInput>,
    ) {
      const decoded = yield* authorized(ListProductsInput, ProductCapabilities.productRead)(input)

      return yield* store.listProducts(decoded)
    })

    const listCategories = Effect.fn("ProductService.listCategories")(function* (
      input: Schema.Codec.Encoded<typeof ListCategoriesInput>,
    ) {
      const decoded = yield* authorized(ListCategoriesInput, ProductCapabilities.productRead)(input)

      return yield* store.listCategories(decoded.tenantId)
    })

    const findByCodes = Effect.fn("ProductService.findByCodes")(function* (
      input: Schema.Codec.Encoded<typeof FindProductCodesInput>,
    ) {
      const decoded = yield* authorized(
        FindProductCodesInput,
        ProductCapabilities.productRead,
      )(input)

      return decoded.codes.length === 0
        ? []
        : yield* store.findByCodes(decoded.tenantId, decoded.codes)
    })

    const load = Effect.fnUntraced(function* ({
      tenantId,
      productId,
    }: Record<"tenantId" | "productId", string>) {
      return (
        (yield* store.getProduct(tenantId, productId)) ??
        (yield* Effect.fail(new ProductNotFound({ tenantId, productId })))
      )
    })

    const getProduct = Effect.fn("ProductService.getProduct")(function* (
      input: Schema.Codec.Encoded<typeof GetProductInput>,
    ) {
      return yield* load(yield* authorized(GetProductInput, ProductCapabilities.productRead)(input))
    })

    const changeProduct = Effect.fn("ProductService.changeProduct")(function* (
      input: Schema.Codec.Encoded<typeof ChangeProductInput>,
    ) {
      const { principal, ...asked } = yield* authorized(
        ChangeProductInput,
        ProductCapabilities.productChange,
      )(input)

      yield* store.changeProduct({ ...asked, changedBy: principal.userAccountId })

      return yield* load(asked)
    })

    const listChanges = Effect.fn("ProductService.listChanges")(function* (
      input: Schema.Codec.Encoded<typeof GetProductInput>,
    ) {
      const decoded = yield* authorized(GetProductInput, ProductCapabilities.productRead)(input)
      const { tenantId, id } = yield* load(decoded)

      return yield* store.listChanges(tenantId, id)
    })

    const createProduct = Effect.fn("ProductService.createProduct")(function* (
      input: Schema.Codec.Encoded<typeof CreateProductInput>,
    ) {
      const decoded = yield* authorized(
        CreateProductInput,
        ProductCapabilities.productCreate,
      )(input)

      const { principal: _principal, ...command } = decoded

      return yield* store.createProduct({ ...command, code: command.code.toUpperCase() })
    })

    return {
      listProducts,
      listCategories,
      findByCodes,
      getProduct,
      createProduct,
      changeProduct,
      listChanges,
    } satisfies ProductService
  })
