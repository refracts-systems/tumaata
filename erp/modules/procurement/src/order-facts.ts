import * as Effect from "effect/Effect"

import {
  formatSignedMinor,
  requireExactMajorToMinor,
} from "../../../../framework/foundation/mod.ts"
import type { Principal as PrincipalSchema } from "../../../../framework/modules/auth/mod.ts"
import { ProductInactive, type ProductService } from "../../product/mod.ts"
import type { TaxService } from "../../tax/mod.ts"

/**
 * The facts an order line records besides its item, quantity, and price (ADR-0188): the product's
 * unit, and the tax the Tax service estimates. Both ways of creating an order, the confirmation, and
 * the memory store use these functions.
 */

type Scope = { readonly principal: typeof PrincipalSchema.Type; readonly tenantId: string }

type OrderLine = {
  readonly id: string
  readonly quantity: string
  readonly unitPrice: string
  readonly taxCodeId: string | null
}

export type LineTax = {
  readonly netAmount: string
  readonly taxRate: string
  readonly taxAmount: string
}

/** Tax takes this many lines, or products, at a time; an order may have more. */
const taxBatchSize = 500

const batchesOf = <A>(values: ReadonlyArray<A>) =>
  Array.from({ length: Math.ceil(values.length / taxBatchSize) }, (_, index) =>
    values.slice(index * taxBatchSize, (index + 1) * taxBatchSize),
  )

/** The products of an order by id; one that does not exist refuses it. */
export const loadOrderProducts = Effect.fnUntraced(function* (
  products: ProductService,
  scope: Scope,
  productIds: ReadonlyArray<string>,
) {
  const found = yield* Effect.forEach(new Set(productIds), (productId) =>
    products.getProduct({ ...scope, productId }),
  )

  return new Map(found.map((product) => [product.id, product]))
})

/**
 * The products of an order that is written; one that is no longer used refuses it (PRD-ACT-1), except where the
 * draft had it before.
 */
export const loadOrderableProducts = Effect.fnUntraced(function* (
  products: ProductService,
  scope: Scope,
  productIds: ReadonlyArray<string>,
  orderedBefore: ReadonlySet<string> = new Set(),
) {
  const found = yield* loadOrderProducts(products, scope, productIds)
  const inactive = [...found.values()].find(({ id, active }) => !active && !orderedBefore.has(id))

  if (inactive !== undefined) {
    return yield* Effect.fail(
      new ProductInactive({ tenantId: scope.tenantId, productId: inactive.id }),
    )
  }

  return found
})

/** The default purchase tax code of each product, or null. */
export const defaultTaxCodes = Effect.fnUntraced(function* (
  tax: TaxService,
  scope: Scope,
  productIds: ReadonlyArray<string>,
) {
  const parts = yield* Effect.forEach(batchesOf([...new Set(productIds)]), (part) =>
    tax.determineTaxCodes({ ...scope, direction: "purchase", productIds: part }),
  )

  return new Map(parts.flatMap((part) => [...part]))
})

/**
 * The tax of an order with the rates in force on `date`. It is an estimate: the supplier's bill
 * decides the tax that is due. Tax rounds per line, so computing in parts changes no amount.
 */
export const estimateOrderTax = Effect.fnUntraced(function* (
  tax: TaxService,
  scope: Scope,
  date: string,
  lines: ReadonlyArray<OrderLine>,
) {
  const amounts = lines.map((line) => ({
    key: line.id,
    base: formatSignedMinor(requireExactMajorToMinor(line.unitPrice, 2) * BigInt(line.quantity), 2),
    taxCodeId: line.taxCodeId,
  }))

  const parts = yield* Effect.forEach(batchesOf(amounts), (part) =>
    tax.computeTax({ ...scope, direction: "purchase", date, lines: part }),
  )

  const computed = parts.flatMap((part) => part.lines)

  const sum = (values: ReadonlyArray<string>) =>
    values.reduce((total, value) => total + requireExactMajorToMinor(value, 2), 0n)

  const taxTotal = sum(computed.map((line) => line.tax))

  return {
    byLine: new Map(
      computed.map((line): readonly [string, LineTax] => [
        line.key,
        { netAmount: line.base, taxRate: line.rate, taxAmount: line.tax },
      ]),
    ),
    taxTotal: formatSignedMinor(taxTotal, 2),
    grandTotal: formatSignedMinor(taxTotal + sum(computed.map((line) => line.base)), 2),
  }
})
