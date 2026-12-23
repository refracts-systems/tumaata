import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { CalendarDate, majorToMinor, minorToMajor } from "../../../../framework/foundation/mod.ts"
import type { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { ProductServiceContract } from "../../product/mod.ts"
import type { ProductPriceType, SalesDocumentServiceContract } from "../../sales/mod.ts"
import type { ImportRowError } from "./contract.ts"
import { type FileLayout, rowError } from "./import-file.ts"
import { codeErrors } from "./product-import.ts"

/** The only mapping revision so far: fixed headers, named by the code that reads them. */
export const PriceMappingRevision = "price-csv-v1"

const MaxListNameLength = 256
const AmountPattern = /^\d{1,18}(\.\d{1,2})?$/

export const PriceRowFields = Schema.Struct({
  priceList: Schema.String,
  productCode: Schema.String,
  unitPrice: Schema.String,
  /** Null starts the price on the day it is applied. */
  effectiveFrom: Schema.NullOr(CalendarDate),
})

export type PriceRowFields = Schema.Schema.Type<typeof PriceRowFields>

/** A checked row, ready for the owner command. */
export interface ResolvedPrice {
  readonly priceListId: string
  readonly productId: string
  readonly unitPrice: string
  readonly effectiveFrom: string
}

const isDate = Schema.is(CalendarDate)

const listErrors = (name: string) => {
  if (name === "") {
    return [rowError("price_list", "price_list_blank", "The name of the price list is required.")]
  }

  return name.length > MaxListNameLength
    ? [
        rowError(
          "price_list",
          "text_too_long",
          `The name of the price list is longer than ${MaxListNameLength}.`,
        ),
      ]
    : []
}

/** Two decimals, so `100` and `100.00` are the same content. */
const normalizedAmount = (value: string) => {
  if (!AmountPattern.test(value)) return undefined

  const minor = majorToMinor(value, 2)
  const major = minor.ok ? minorToMajor(minor.value, 2) : minor

  return major.ok ? major.value : undefined
}

/**
 * Mapping revision `price-csv-v1`: `source_id`, `price_list`, `product_code`, `unit_price`, and the
 * optional `effective_from` (`YYYY-MM-DD`; the day of the apply when empty).
 */
export const PriceLayout: FileLayout<PriceRowFields> = {
  requiredColumns: ["price_list", "product_code", "unit_price"],
  read: (cell) => {
    const priceList = cell("price_list")
    const productCode = cell("product_code").toUpperCase()
    const unitPrice = normalizedAmount(cell("unit_price"))
    const effectiveFrom = cell("effective_from")

    const errors = [
      ...listErrors(priceList),
      ...codeErrors("product_code", productCode),
      // A separator is refused rather than guessed: `1.500` can be 1500 or 1.5.
      ...(unitPrice === undefined
        ? [
            rowError(
              "unit_price",
              "price_invalid",
              "The price must be digits with at most two decimals after a point, such as 1500 or 1500.50.",
            ),
          ]
        : []),
      ...(effectiveFrom !== "" && !isDate(effectiveFrom)
        ? [rowError("effective_from", "date_invalid", "The start date must be a YYYY-MM-DD date.")]
        : []),
    ]

    return {
      errors,
      fields:
        errors.length === 0 && unitPrice !== undefined
          ? {
              priceList,
              productCode,
              unitPrice,
              effectiveFrom: effectiveFrom === "" ? null : effectiveFrom,
            }
          : undefined,
    }
  },
  unique: {
    valueOf: (cell) => {
      const key = [cell("price_list"), cell("product_code").toUpperCase()]

      return key.includes("") ? "" : JSON.stringify(key)
    },
    error: rowError(
      "product_code",
      "price_duplicate",
      "The product appears more than once for this price list in the file.",
    ),
  },
}

const listUnknown = rowError(
  "price_list",
  "price_list_unknown",
  "No price list has exactly this name. Create the list, with its currency, first.",
)

const productUnknown = rowError(
  "product_code",
  "product_unknown",
  "No product has this code. Import or create the product first.",
)

const datePassed = rowError("effective_from", "date_passed", "The start date has passed.")

const priceTaken = rowError(
  "unit_price",
  "price_taken",
  "The product already has another price on this list on the start date.",
)

/** The price on a day that is not before today. */
const priceFrom = (price: ProductPriceType, date: string) => {
  const change = price.scheduled.findLast((later) => later.effectiveFrom <= date)

  return change === undefined ? price.unitPrice : change.unitPrice
}

interface PriceScope {
  readonly principal: Schema.Codec.Encoded<typeof Principal>
  readonly tenantId: string
  readonly today: string
}

/** Every price of a list by product id. */
const readPrices = Effect.fn("Onboarding.readPrices")(function* (
  sales: SalesDocumentServiceContract,
  scope: PriceScope,
  priceListId: string,
) {
  const query = { ...scope, priceListId, limit: 1_000 }
  let page = yield* sales.listPrices(query)
  const prices = [...page.prices]

  while (page.nextAfterProductId !== null) {
    page = yield* sales.listPrices({ ...query, afterProductId: page.nextAfterProductId })
    prices.push(...page.prices)
  }

  return new Map(prices.map((price) => [price.productId, price]))
})

/** What Sales and Product hold for the rows of a file. */
interface PriceFacts {
  readonly today: string
  readonly listIds: ReadonlyMap<string, string>
  readonly productIds: ReadonlyMap<string, string>
  /** By list id, then product id. */
  readonly prices: ReadonlyMap<string, ReadonlyMap<string, ProductPriceType>>
}

/** A temporary price of today is kept even at the same amount: a regular one would end it. */
const canStart = (
  price: ProductPriceType | undefined,
  unitPrice: string,
  date: string,
  today: string,
) => {
  if (price === undefined) return true

  if (date === today && price.effectiveTo !== null) return false

  const now = priceFrom(price, date)

  return now === null || now === unitPrice
}

/** The owner command of a row, or why the owner would refuse it. */
const resolveRow = (
  { today, listIds, productIds, prices }: PriceFacts,
  { priceList, productCode, unitPrice, effectiveFrom: startDate }: PriceRowFields,
): ResolvedPrice | ReadonlyArray<ImportRowError> => {
  const effectiveFrom = startDate ?? today
  const priceListId = listIds.get(priceList)
  const productId = productIds.get(productCode)

  if (priceListId === undefined || productId === undefined || effectiveFrom < today) {
    const problems = [
      { found: priceListId === undefined, error: listUnknown },
      { found: productId === undefined, error: productUnknown },
      { found: effectiveFrom < today, error: datePassed },
    ]

    return problems.flatMap(({ found, error }) => (found ? [error] : []))
  }

  const price = prices.get(priceListId)?.get(productId)

  return canStart(price, unitPrice, effectiveFrom, today)
    ? { priceListId, productId, unitPrice, effectiveFrom }
    : [priceTaken]
}

/**
 * Resolves names and codes to ids, and reports the rows the owner would refuse. A regular price that
 * is already the same on the start date is no conflict, as in the owner command.
 */
export const resolvePriceRows = Effect.fn("Onboarding.resolvePriceRows")(function* (
  sales: SalesDocumentServiceContract,
  products: ProductServiceContract,
  scope: PriceScope,
  rows: ReadonlyArray<{ readonly rowNumber: number; readonly fields: PriceRowFields }>,
) {
  const resolved = new Map<number, ResolvedPrice>()
  const refused: Array<{ rowNumber: number; errors: ReadonlyArray<ImportRowError> }> = []

  if (rows.length === 0) return { resolved, refused }

  const named = new Set(rows.map(({ fields }) => fields.priceList))
  const lists = (yield* sales.listPriceLists(scope)).filter((list) => named.has(list.name))

  const found = yield* products.findByCodes({
    principal: scope.principal,
    tenantId: scope.tenantId,
    codes: [...new Set(rows.map(({ fields }) => fields.productCode))],
  })

  const prices = yield* Effect.forEach(lists, ({ id }) =>
    Effect.map(readPrices(sales, scope, id), (ofList) => [id, ofList] as const),
  )

  const facts = {
    today: scope.today,
    listIds: new Map(lists.map((list) => [list.name, list.id])),
    productIds: new Map(found.map((product) => [product.code, product.id])),
    prices: new Map(prices),
  }

  for (const { rowNumber, fields } of rows) {
    const outcome = resolveRow(facts, fields)

    if ("priceListId" in outcome) resolved.set(rowNumber, outcome)
    else refused.push({ rowNumber, errors: outcome })
  }

  return { resolved, refused }
})
