import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { ProductService } from "../../erp/modules/product/mod.ts"
import { TaxService } from "../../erp/modules/tax/mod.ts"
import { partial } from "./partial.ts"

/** Every item is a product kept in pieces, and no product has a tax code. */
export const untaxedPieces = Layer.merge(
  Layer.succeed(
    ProductService,
    partial<ProductService>()({
      getProduct: (input: { readonly tenantId: string; readonly productId: string }) =>
        Effect.succeed({
          id: input.productId,
          tenantId: input.tenantId,
          code: "ITEM",
          name: "Item",
          type: "stockable" as const,
          unitOfMeasure: "PCS",
          active: true,
        }),
    }),
  ),
  Layer.succeed(
    TaxService,
    partial<TaxService>()({
      determineTaxCodes: (input: { readonly productIds: ReadonlyArray<string> }) =>
        Effect.succeed(new Map(input.productIds.map((id) => [id, null]))),
      computeTax: (input: {
        readonly lines: ReadonlyArray<{ readonly key: string; readonly base: string }>
      }) =>
        Effect.succeed({
          lines: input.lines.map(({ key, base }) => ({
            key,
            base,
            taxCodeId: null,
            rate: "0.0000",
            tax: "0.00",
          })),
          summary: [],
          totalTax: "0.00",
        }),
    }),
  ),
)
