import { and, eq, inArray, lte } from "drizzle-orm"

import { customers, priceListItems, priceLists } from "../../../../db/schema/sales.ts"
import type { DrizzleTransaction } from "../../../../framework/foundation/mod.ts"
import { pricesInEffect } from "./price-plan.ts"

/** What the customer's price list asks on a day, when it is in the currency of the order. */
export const listedPrices = async (
  tx: DrizzleTransaction,
  order: {
    readonly tenantId: string
    readonly customerId: string
    readonly currency: string | null | undefined
    readonly lines: ReadonlyArray<{ readonly itemId: string }>
  },
  today: string,
) => {
  const { tenantId, customerId, currency } = order

  if (currency == null) return new Map<string, string>()

  const rows = await tx
    .select({
      productId: priceListItems.productId,
      effectiveFrom: priceListItems.effectiveFrom,
      effectiveTo: priceListItems.effectiveTo,
      unitPrice: priceListItems.unitPrice,
    })
    .from(customers)
    .innerJoin(
      priceLists,
      and(
        eq(priceLists.tenantId, customers.tenantId),
        eq(priceLists.id, customers.priceListId),
        eq(priceLists.currency, currency),
      ),
    )
    .innerJoin(
      priceListItems,
      and(
        eq(priceListItems.tenantId, priceLists.tenantId),
        eq(priceListItems.priceListId, priceLists.id),
        inArray(
          priceListItems.productId,
          order.lines.map(({ itemId }) => itemId),
        ),
        lte(priceListItems.effectiveFrom, today),
      ),
    )
    .where(and(eq(customers.tenantId, tenantId), eq(customers.id, customerId)))

  return pricesInEffect(rows, today)
}
