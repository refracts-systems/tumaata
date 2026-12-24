import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import type { Principal } from "../../../../framework/modules/auth/mod.ts"
import { ItemTracking, type StockKeepingServiceContract } from "../../inventory/mod.ts"
import { type ProductServiceContract, ProductType, UnitOfMeasure } from "../../product/mod.ts"
import type { ImportRowError } from "./contract.ts"
import { codeErrors, type FileLayout, rowError } from "./import-file.ts"
import { decodeRows, type ImportScope, planEach } from "./import-plan.ts"
import type { StoredImportRow } from "./store.ts"

/** The only mapping revision so far: fixed headers, named by the code that reads them. */
export const ProductMappingRevision = "product-csv-v1"

const MaxTextLength = 256

/** What a valid row hands the owner commands; `tracking` is null unless the product is stockable. */
export const ProductRowFields = Schema.Struct({
  code: Schema.String,
  name: Schema.String,
  type: ProductType,
  category: Schema.NullOr(Schema.String),
  unitOfMeasure: UnitOfMeasure,
  tracking: Schema.NullOr(ItemTracking),
})

export type ProductRowFields = Schema.Schema.Type<typeof ProductRowFields>

const isType = Schema.is(ProductType)
const isUnit = Schema.is(UnitOfMeasure)
const isTracking = Schema.is(ItemTracking)

const textErrors = (name: string, category: string) => {
  const errors: Array<ImportRowError> = []

  if (name === "") errors.push(rowError("name", "name_blank", "The name is required."))

  if (name.length > MaxTextLength) {
    errors.push(rowError("name", "text_too_long", `The name is longer than ${MaxTextLength}.`))
  }

  if (category.length > MaxTextLength) {
    errors.push(
      rowError("category", "text_too_long", `The category is longer than ${MaxTextLength}.`),
    )
  }

  return errors
}

const trackingError = (message: string) => rowError("tracking", "tracking_invalid", message)

const kindErrors = (type: string, unitOfMeasure: string, tracking: string) => {
  const errors: Array<ImportRowError> = []

  if (!isType(type)) {
    errors.push(
      rowError("type", "type_invalid", "The type must be stockable, consumable, or service."),
    )
  }

  if (!isUnit(unitOfMeasure)) {
    errors.push(
      rowError(
        "unit_of_measure",
        "unit_invalid",
        "The unit must start with a letter and hold only letters, digits, - and _.",
      ),
    )
  }

  if (!isTracking(tracking)) {
    errors.push(trackingError("The tracking must be none, lot, or serial."))
  } else if (tracking !== "none" && isType(type) && type !== "stockable") {
    errors.push(trackingError("Only a stockable product is tracked."))
  }

  return errors
}

const productCodeTaken = rowError(
  "code",
  "code_taken",
  "A product with this code already exists and was not created by this source.",
)

/**
 * Mapping revision `product-csv-v1`: `source_id`, `code`, `name`, `type`, and the optional
 * `category`, `unit_of_measure` (EA when empty) and `tracking` (none when empty; stockable only).
 */
export const ProductLayout: FileLayout<ProductRowFields> = {
  requiredColumns: ["code", "name", "type"],
  read: (cell) => {
    const code = cell("code").toUpperCase()
    const name = cell("name")
    const type = cell("type").toLowerCase()
    const category = cell("category")
    const unitOfMeasure = cell("unit_of_measure").toUpperCase() || "EA"
    const tracking = cell("tracking").toLowerCase() || "none"

    const errors = [
      ...codeErrors("code", "product code", code),
      ...textErrors(name, category),
      ...kindErrors(type, unitOfMeasure, tracking),
    ]

    return {
      errors,
      fields:
        errors.length === 0 && isType(type) && isTracking(tracking)
          ? {
              code,
              name,
              type,
              category: category === "" ? null : category,
              unitOfMeasure,
              tracking: type === "stockable" ? tracking : null,
            }
          : undefined,
    }
  },
  unique: {
    valueOf: (cell) => cell("code").toUpperCase(),
    error: rowError("code", "code_duplicate", "The code appears more than once in the file."),
  },
}

/**
 * Creates the product through its owner command, and registers a stockable one as a stock item, so
 * that opening stock and receipts can name it.
 */
const applyProductRow = Effect.fn("Onboarding.applyProductRow")(function* (
  products: ProductServiceContract,
  stock: StockKeepingServiceContract,
  principal: Schema.Codec.Encoded<typeof Principal>,
  tenantId: string,
  fields: ProductRowFields,
) {
  const { category, tracking, ...product } = fields

  const command = { principal, tenantId, ...product }

  const created = yield* products.createProduct(
    category === null ? command : { ...command, category },
  )

  if (tracking !== null) {
    yield* stock.registerProductItem({ principal, tenantId, productId: created.id, tracking })
  }

  return created.id
})

/** Creates each product whose code is free. */
export const planProducts = Effect.fn("Onboarding.planProducts")(function* (
  products: ProductServiceContract,
  stock: StockKeepingServiceContract,
  { principal, tenantId }: ImportScope,
  stored: ReadonlyArray<StoredImportRow>,
) {
  const rows = yield* decodeRows(ProductRowFields, stored)

  const found = yield* products.findByCodes({
    principal,
    tenantId,
    codes: rows.map(({ fields }) => fields.code),
  })

  const taken = new Set(found.map(({ code }) => code))

  return planEach(rows, (fields) =>
    taken.has(fields.code)
      ? [productCodeTaken]
      : applyProductRow(products, stock, principal, tenantId, fields),
  )
})
