import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  type DatabaseFailure,
  InstantString,
  Uuid,
  TrimmedText,
  UpperCode,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import type { ProductAlreadyExists, ProductNotFound } from "./errors.ts"

const Name = TrimmedText(256)
const Code = UpperCode(64)
const ScopedInput = { principal: Principal, tenantId: Uuid }

/** Stockable products keep stock in Inventory; consumables and services never do. */
export const ProductType = Schema.Literals(["stockable", "consumable", "service"])

export type ProductType = Schema.Schema.Type<typeof ProductType>

export const UnitOfMeasure = Schema.String.check(Schema.isPattern(/^[A-Z][A-Z0-9_-]*$/))

export const Product = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  code: Code,
  name: Name,
  type: ProductType,
  category: Schema.NullOr(Name),
  unitOfMeasure: UnitOfMeasure,
  active: Schema.Boolean,
})

export type Product = Schema.Schema.Type<typeof Product>

export const ListProductsInput = Schema.Struct({
  ...ScopedInput,
  search: Schema.optionalKey(Name),
  category: Schema.optionalKey(Name),
  /** The code of the last product already read; products are listed by code. */
  afterCode: Schema.optionalKey(Name),
  type: Schema.optionalKey(ProductType),
  /** Only these products, for a list narrowed by its custom fields. */
  ids: Schema.optionalKey(Schema.Array(Uuid).check(Schema.isMaxLength(1_000))),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
})

export const ListCategoriesInput = Schema.Struct(ScopedInput)

export const GetProductInput = Schema.Struct({ ...ScopedInput, productId: Uuid })

export const CreateProductInput = Schema.Struct({
  ...ScopedInput,
  /** Upper-cased on input; unique per tenant. */
  code: TrimmedText(64),
  name: Name,
  type: ProductType,
  category: Schema.optionalKey(Name),
  unitOfMeasure: Schema.optionalKey(UnitOfMeasure),
})

export const FindProductCodesInput = Schema.Struct({
  ...ScopedInput,
  codes: Schema.Array(Code).check(Schema.isMaxLength(2_000)),
})

/** Only what differs is named; the code, the type, and the unit of a product stay. */
export const ChangeProductInput = Schema.Struct({
  ...ScopedInput,
  productId: Uuid,
  name: Schema.optionalKey(Name),
  /** Null takes the category away. */
  category: Schema.optionalKey(Schema.NullOr(Name)),
  /** False when nothing new is to be promised with it. */
  active: Schema.optionalKey(Schema.Boolean),
  reason: TrimmedText(500),
}).check(
  Schema.makeFilter(
    ({ name, category, active }) =>
      name !== undefined || category !== undefined || active !== undefined,
    { expected: "a name, a category, or whether it is active" },
  ),
)

/** What the product was before a change. */
export const ProductChange = Schema.Struct({
  id: Uuid,
  before: Schema.Struct({ name: Name, category: Schema.NullOr(Name), active: Schema.Boolean }),
  reason: Schema.String,
  changedBy: Schema.String,
  changedAt: InstantString,
})

export type ProductChange = Schema.Schema.Type<typeof ProductChange>

export type ProductCode = Pick<Product, "id" | "code">

export type ListProductsCommand = Schema.Schema.Type<typeof ListProductsInput>

export type CreateProductCommand = Omit<Schema.Schema.Type<typeof CreateProductInput>, "principal">

export type ChangeProductCommand = Omit<
  Schema.Schema.Type<typeof ChangeProductInput>,
  "principal"
> & { readonly changedBy: string }

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

export interface ProductService {
  readonly listProducts: (
    input: Schema.Codec.Encoded<typeof ListProductsInput>,
  ) => Effect.Effect<ReadonlyArray<Product>, CommonFailure>
  /** The categories in use, by name. */
  readonly listCategories: (
    input: Schema.Codec.Encoded<typeof ListCategoriesInput>,
  ) => Effect.Effect<ReadonlyArray<string>, CommonFailure>
  /** The products of the tenant that have one of the given codes. */
  readonly findByCodes: (
    input: Schema.Codec.Encoded<typeof FindProductCodesInput>,
  ) => Effect.Effect<ReadonlyArray<ProductCode>, CommonFailure>
  readonly getProduct: (
    input: Schema.Codec.Encoded<typeof GetProductInput>,
  ) => Effect.Effect<Product, ProductNotFound | CommonFailure>
  readonly createProduct: (
    input: Schema.Codec.Encoded<typeof CreateProductInput>,
  ) => Effect.Effect<Product, ProductAlreadyExists | CommonFailure>
  /** Changes a product and keeps what it was. Naming what it is already changes nothing. */
  readonly changeProduct: (
    input: Schema.Codec.Encoded<typeof ChangeProductInput>,
  ) => Effect.Effect<Product, ProductNotFound | CommonFailure>
  /** What the product was before each change, the newest first. */
  readonly listChanges: (
    input: Schema.Codec.Encoded<typeof GetProductInput>,
  ) => Effect.Effect<ReadonlyArray<ProductChange>, ProductNotFound | CommonFailure>
}

export const ProductService = Context.Service<ProductService>("tumaata/ProductService")
