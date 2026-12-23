import { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, lte } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import { customers, priceListItems, priceLists } from "../../../../db/schema/sales.ts"
import { addDays, Database, isDatabaseConstraint } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { SalesCapabilities } from "./capabilities.ts"
import {
  CancelScheduledPricesInput,
  ListPriceListsInput,
  ListPricesInput,
  SavePricesInput,
} from "./documents-contract.ts"
import {
  PriceChanged,
  PriceDatePassed,
  PriceListNotFound,
  PricePeriodInvalid,
  PriceProductNotFound,
} from "./errors.ts"
import { type DatedPrice, planPrice } from "./price-plan.ts"
import { normalizeMoney } from "./quotation.ts"

/** Dated prices start here when they existed before prices had dates (ADR-0181). */
const BeginningOfTime = "1970-01-01"

const normalized = (price: string | null) => (price === null ? null : normalizeMoney(price))

const groupBy = <A>(rows: ReadonlyArray<A>, key: (row: A) => string) => {
  const groups = new Map<string, A[]>()

  for (const row of rows) {
    const group = groups.get(key(row))

    if (group === undefined) groups.set(key(row), [row])
    else group.push(row)
  }

  return groups
}

const priceKey = (row: { readonly priceListId: string; readonly productId: string }) =>
  `${row.priceListId}/${row.productId}`

/** Reads and bulk changes of the dated prices on a price list (SAL-PRICE-1 to SAL-PRICE-3). */
export const makePriceListOperations = Effect.gen(function* () {
  const database = yield* Database
  const authorized = scopedCommand(yield* AuthorizationService)

  const listPriceLists = Effect.fn("SalesDocumentService.listPriceLists")(function* (
    input: Schema.Codec.Encoded<typeof ListPriceListsInput>,
  ) {
    const { tenantId, today } = yield* authorized(
      ListPriceListsInput,
      SalesCapabilities.priceListRead,
    )(input)

    const read = yield* database.transaction(async (tx) => {
      const inEffect = tx
        .selectDistinctOn([priceListItems.priceListId, priceListItems.productId], {
          priceListId: priceListItems.priceListId,
          unitPrice: priceListItems.unitPrice,
        })
        .from(priceListItems)
        .where(and(eq(priceListItems.tenantId, tenantId), lte(priceListItems.effectiveFrom, today)))
        .orderBy(
          priceListItems.priceListId,
          priceListItems.productId,
          desc(priceListItems.effectiveFrom),
        )
        .as("in_effect")

      return {
        lists: await tx
          .select({
            id: priceLists.id,
            tenantId: priceLists.tenantId,
            name: priceLists.name,
            currency: priceLists.currency,
          })
          .from(priceLists)
          .where(eq(priceLists.tenantId, tenantId))
          .orderBy(asc(priceLists.name)),
        prices: await tx
          .select({ priceListId: inEffect.priceListId, total: count() })
          .from(inEffect)
          .where(isNotNull(inEffect.unitPrice))
          .groupBy(inEffect.priceListId),
        customers: await tx
          .select({ priceListId: customers.priceListId, total: count() })
          .from(customers)
          .where(and(eq(customers.tenantId, tenantId), isNotNull(customers.priceListId)))
          .groupBy(customers.priceListId),
      }
    }, "sales.price_list.list")

    const priceCounts = new Map(read.prices.map((row) => [row.priceListId, row.total]))
    const customerCounts = new Map(read.customers.map((row) => [row.priceListId, row.total]))

    return read.lists.map((list) => ({
      ...list,
      priceCount: priceCounts.get(list.id) ?? 0,
      customerCount: customerCounts.get(list.id) ?? 0,
    }))
  })

  const listPrices = Effect.fn("SalesDocumentService.listPrices")(function* (
    input: Schema.Codec.Encoded<typeof ListPricesInput>,
  ) {
    const decoded = yield* authorized(ListPricesInput, SalesCapabilities.priceListRead)(input)
    const { tenantId, priceListId, today, afterProductId, limit = 500 } = decoded

    const onList = and(
      eq(priceListItems.tenantId, tenantId),
      eq(priceListItems.priceListId, priceListId),
    )

    const read = yield* database.transaction(async (tx) => {
      const list = await tx
        .select({ id: priceLists.id })
        .from(priceLists)
        .where(and(eq(priceLists.tenantId, tenantId), eq(priceLists.id, priceListId)))

      if (list[0] === undefined) return undefined

      const page = await tx
        .selectDistinct({ productId: priceListItems.productId })
        .from(priceListItems)
        .where(
          and(
            onList,
            afterProductId === undefined ? undefined : gt(priceListItems.productId, afterProductId),
          ),
        )
        .orderBy(asc(priceListItems.productId))
        .limit(limit + 1)

      const productIds = page.slice(0, limit).map((row) => row.productId)
      const onPage = and(onList, inArray(priceListItems.productId, productIds))

      return {
        productIds,
        more: page.length > limit,
        inEffect: await tx
          .selectDistinctOn([priceListItems.productId], {
            productId: priceListItems.productId,
            effectiveFrom: priceListItems.effectiveFrom,
            unitPrice: priceListItems.unitPrice,
          })
          .from(priceListItems)
          .where(and(onPage, lte(priceListItems.effectiveFrom, today)))
          .orderBy(priceListItems.productId, desc(priceListItems.effectiveFrom)),
        scheduled: await tx
          .select({
            productId: priceListItems.productId,
            effectiveFrom: priceListItems.effectiveFrom,
            unitPrice: priceListItems.unitPrice,
          })
          .from(priceListItems)
          .where(and(onPage, gt(priceListItems.effectiveFrom, today)))
          .orderBy(asc(priceListItems.productId), asc(priceListItems.effectiveFrom)),
      }
    }, "sales.price_list.prices")

    if (read === undefined) {
      return yield* Effect.fail(new PriceListNotFound({ tenantId, priceListId }))
    }

    const inEffect = new Map(read.inEffect.map((row) => [row.productId, row]))
    const scheduled = groupBy(read.scheduled, (row) => row.productId)

    return {
      prices: read.productIds.map((productId) => {
        const current = inEffect.get(productId)

        return {
          productId,
          unitPrice: normalized(current?.unitPrice ?? null),
          effectiveFrom:
            current === undefined || current.effectiveFrom === BeginningOfTime
              ? null
              : current.effectiveFrom,
          scheduled: (scheduled.get(productId) ?? []).map((row) => ({
            effectiveFrom: row.effectiveFrom,
            unitPrice: normalized(row.unitPrice),
          })),
        }
      }),
      nextAfterProductId: read.more ? read.productIds.at(-1)! : null,
    }
  })

  const savePrices = Effect.fn("SalesDocumentService.savePrices")(function* (
    input: Schema.Codec.Encoded<typeof SavePricesInput>,
  ) {
    const decoded = yield* authorized(SavePricesInput, SalesCapabilities.priceListConfigure)(input)
    const { tenantId, today, effectiveFrom = today, effectiveTo } = decoded

    if (effectiveFrom < today) {
      return yield* Effect.fail(new PriceDatePassed({ tenantId, effectiveFrom, today }))
    }

    // The day after the last possible date sorts before every date, so it is refused here too.
    if (effectiveTo !== undefined && addDays(effectiveTo, 1) <= effectiveFrom) {
      return yield* Effect.fail(new PricePeriodInvalid({ tenantId, effectiveFrom, effectiveTo }))
    }

    // PostgreSQL returns lowercase ids, and stored prices are matched to the change by id.
    const changes = decoded.prices.map((price) => ({
      ...price,
      priceListId: price.priceListId.toLowerCase(),
      productId: price.productId.toLowerCase(),
    }))

    const byList = groupBy(changes, (price) => price.priceListId)
    const listIds = [...byList.keys()]

    const outcome = yield* database
      .transaction(async (tx) => {
        // Locking the lists orders concurrent saves; locking the rows also waits for `setPrice`.
        const lists = await tx
          .select({ id: priceLists.id })
          .from(priceLists)
          .where(and(eq(priceLists.tenantId, tenantId), inArray(priceLists.id, listIds)))
          .orderBy(asc(priceLists.id))
          .for("update")

        const found = new Set(lists.map((list) => list.id))
        const missing = listIds.find((id) => !found.has(id))

        if (missing !== undefined) {
          return new PriceListNotFound({ tenantId, priceListId: missing })
        }

        const rows: Array<DatedPrice & { priceListId: string; productId: string }> = []

        for (const [priceListId, prices] of byList) {
          const stored = await tx
            .select({
              priceListId: priceListItems.priceListId,
              productId: priceListItems.productId,
              effectiveFrom: priceListItems.effectiveFrom,
              unitPrice: priceListItems.unitPrice,
            })
            .from(priceListItems)
            .where(
              and(
                eq(priceListItems.tenantId, tenantId),
                eq(priceListItems.priceListId, priceListId),
                inArray(
                  priceListItems.productId,
                  prices.map((price) => price.productId),
                ),
              ),
            )
            .orderBy(asc(priceListItems.productId), asc(priceListItems.effectiveFrom))
            .for("update")

          rows.push(...stored.map((row) => ({ ...row, unitPrice: normalized(row.unitPrice) })))
        }

        const dated = groupBy(rows, priceKey)

        const plans = changes.map((price) => ({
          price,
          plan: planPrice(dated.get(priceKey(price)) ?? [], {
            effectiveFrom,
            effectiveTo,
            unitPrice: normalized(price.unitPrice),
            expectedPrice: normalized(price.expectedPrice),
          }),
        }))

        const changed = plans.flatMap(({ price, plan }) =>
          plan === undefined
            ? [{ priceListId: price.priceListId, productId: price.productId }]
            : [],
        )

        if (changed.length > 0) return new PriceChanged({ tenantId, prices: changed })

        for (const [priceListId, prices] of byList) {
          await tx.delete(priceListItems).where(
            and(
              eq(priceListItems.tenantId, tenantId),
              eq(priceListItems.priceListId, priceListId),
              inArray(
                priceListItems.productId,
                prices.map((price) => price.productId),
              ),
              gte(priceListItems.effectiveFrom, effectiveFrom),
              lte(priceListItems.effectiveFrom, effectiveTo ?? effectiveFrom),
            ),
          )
        }

        await tx.insert(priceListItems).values(
          plans.flatMap(({ price, plan }) =>
            (plan ?? []).map((row) => ({
              tenantId,
              priceListId: price.priceListId,
              productId: price.productId,
              ...row,
            })),
          ),
        )

        return undefined
      }, "sales.price_list.save_prices")
      .pipe(
        Effect.mapError((error) =>
          isDatabaseConstraint(error, "price_list_items_product_fkey", "23503")
            ? new PriceProductNotFound({ tenantId })
            : error,
        ),
      )

    if (outcome !== undefined) return yield* Effect.fail(outcome)

    return { saved: decoded.prices.length }
  })

  const cancelScheduledPrices = Effect.fn("SalesDocumentService.cancelScheduledPrices")(function* (
    input: Schema.Codec.Encoded<typeof CancelScheduledPricesInput>,
  ) {
    const { tenantId, priceListId, productIds, today } = yield* authorized(
      CancelScheduledPricesInput,
      SalesCapabilities.priceListConfigure,
    )(input)

    const cancelled = yield* database.transaction(async (tx) => {
      const list = await tx
        .select({ id: priceLists.id })
        .from(priceLists)
        .where(and(eq(priceLists.tenantId, tenantId), eq(priceLists.id, priceListId)))
        .for("update")

      if (list[0] === undefined) return undefined

      return await tx
        .delete(priceListItems)
        .where(
          and(
            eq(priceListItems.tenantId, tenantId),
            eq(priceListItems.priceListId, priceListId),
            inArray(priceListItems.productId, [...productIds]),
            gt(priceListItems.effectiveFrom, today),
          ),
        )
        .returning({ productId: priceListItems.productId })
    }, "sales.price_list.cancel_scheduled")

    if (cancelled === undefined) {
      return yield* Effect.fail(new PriceListNotFound({ tenantId, priceListId }))
    }

    return { cancelled: new Set(cancelled.map((row) => row.productId)).size }
  })

  return { listPriceLists, listPrices, savePrices, cancelScheduledPrices }
})
