import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
} from "drizzle-orm"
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
  SetPriceInput,
} from "./documents-contract.ts"
import {
  PriceChanged,
  PriceDatePassed,
  PriceListNotFound,
  PricePeriodInvalid,
  PriceProductNotFound,
  ProductPriceNotFound,
} from "./errors.ts"
import { priceOn, upcomingPrices } from "./price-plan.ts"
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

const datedPrice = {
  priceListId: priceListItems.priceListId,
  productId: priceListItems.productId,
  effectiveFrom: priceListItems.effectiveFrom,
  effectiveTo: priceListItems.effectiveTo,
  unitPrice: priceListItems.unitPrice,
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
        .where(
          and(
            eq(priceListItems.tenantId, tenantId),
            lte(priceListItems.effectiveFrom, today),
            or(isNull(priceListItems.effectiveTo), gte(priceListItems.effectiveTo, today)),
          ),
        )
        .orderBy(
          priceListItems.priceListId,
          priceListItems.productId,
          desc(priceListItems.temporary),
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
        // The regular price of today, then everything that starts later or has not ended.
        rows: [
          ...(await tx
            .selectDistinctOn([priceListItems.productId], datedPrice)
            .from(priceListItems)
            .where(
              and(
                onPage,
                isNull(priceListItems.effectiveTo),
                lte(priceListItems.effectiveFrom, today),
              ),
            )
            .orderBy(priceListItems.productId, desc(priceListItems.effectiveFrom))),
          ...(await tx
            .select(datedPrice)
            .from(priceListItems)
            .where(
              and(
                onPage,
                or(gt(priceListItems.effectiveFrom, today), gte(priceListItems.effectiveTo, today)),
              ),
            )),
        ],
      }
    }, "sales.price_list.prices")

    if (read === undefined) {
      return yield* Effect.fail(new PriceListNotFound({ tenantId, priceListId }))
    }

    const rows = groupBy(read.rows, (row) => row.productId)

    return {
      prices: read.productIds.map((productId) => {
        const prices = (rows.get(productId) ?? []).map((row) => ({
          ...row,
          unitPrice: normalized(row.unitPrice),
        }))

        const current = priceOn(prices, today)

        return {
          productId,
          unitPrice: current?.unitPrice ?? null,
          effectiveFrom:
            current === undefined || current.effectiveFrom === BeginningOfTime
              ? null
              : current.effectiveFrom,
          effectiveTo: current?.effectiveTo ?? null,
          scheduled: upcomingPrices(prices, today),
        }
      }),
      nextAfterProductId: read.more ? read.productIds.at(-1)! : null,
    }
  })

  /**
   * Puts prices in effect from a date, for good or until a last day. They end a temporary price that
   * still runs on that date and replace the temporary ones that start within the new period, so
   * temporary prices never overlap. Regular prices change only on the start date of a regular one.
   */
  const startPrices = (command: {
    readonly tenantId: string
    readonly effectiveFrom: string
    readonly effectiveTo: string | null
    readonly changes: ReadonlyArray<{
      readonly priceListId: string
      readonly productId: string
      readonly unitPrice: string | null
      /** Undefined sets the price whatever it is now. */
      readonly expectedPrice?: string | null
    }>
  }) => {
    const { tenantId, effectiveFrom, effectiveTo, changes } = command
    const lastDay = effectiveTo ?? effectiveFrom
    const byList = groupBy(changes, (change) => change.priceListId)
    const listIds = [...byList.keys()]

    return database
      .transaction(async (tx) => {
        // The lock orders concurrent changes of a list.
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

        const ofList = (priceListId: string, prices: ReadonlyArray<{ productId: string }>) =>
          and(
            eq(priceListItems.tenantId, tenantId),
            eq(priceListItems.priceListId, priceListId),
            inArray(
              priceListItems.productId,
              prices.map((price) => price.productId),
            ),
          )

        const stored = []

        for (const [priceListId, prices] of byList) {
          stored.push(
            ...(await tx
              .select(datedPrice)
              .from(priceListItems)
              .where(ofList(priceListId, prices))),
          )
        }

        const dated = groupBy(stored, priceKey)

        const changed = changes.filter((change) => {
          if (change.expectedPrice === undefined) return false

          const now = normalized(
            priceOn(dated.get(priceKey(change)) ?? [], effectiveFrom)?.unitPrice ?? null,
          )

          // The new price is no conflict, so a save can be repeated.
          return now !== normalized(change.expectedPrice) && now !== normalized(change.unitPrice)
        })

        if (changed.length > 0) {
          return new PriceChanged({
            tenantId,
            prices: changed.map(({ priceListId, productId }) => ({ priceListId, productId })),
          })
        }

        for (const [priceListId, prices] of byList) {
          const onProducts = ofList(priceListId, prices)

          await tx
            .update(priceListItems)
            .set({ effectiveTo: addDays(effectiveFrom, -1), updatedAt: new Date() })
            .where(
              and(
                onProducts,
                lt(priceListItems.effectiveFrom, effectiveFrom),
                gte(priceListItems.effectiveTo, effectiveFrom),
              ),
            )
          await tx
            .delete(priceListItems)
            .where(
              and(
                onProducts,
                or(
                  and(
                    isNotNull(priceListItems.effectiveTo),
                    gte(priceListItems.effectiveFrom, effectiveFrom),
                    lte(priceListItems.effectiveFrom, lastDay),
                  ),
                  effectiveTo === null
                    ? and(
                        isNull(priceListItems.effectiveTo),
                        eq(priceListItems.effectiveFrom, effectiveFrom),
                      )
                    : undefined,
                ),
              ),
            )
        }

        const started = await tx
          .insert(priceListItems)
          .values(
            changes.map(({ priceListId, productId, unitPrice }) => ({
              tenantId,
              priceListId,
              productId,
              effectiveFrom,
              effectiveTo,
              unitPrice,
            })),
          )
          .returning({ id: priceListItems.id })

        return started.map((row) => row.id)
      }, "sales.price_list.start_prices")
      .pipe(
        Effect.mapError((error) =>
          isDatabaseConstraint(error, "price_list_items_product_fkey", "23503")
            ? new PriceProductNotFound({ tenantId })
            : error,
        ),
        Effect.flatMap((outcome) =>
          outcome instanceof PriceListNotFound || outcome instanceof PriceChanged
            ? Effect.fail(outcome)
            : Effect.succeed(outcome),
        ),
      )
  }

  const setPrice = Effect.fn("SalesDocumentService.setPrice")(function* (
    input: Schema.Codec.Encoded<typeof SetPriceInput>,
  ) {
    const decoded = yield* authorized(SetPriceInput, SalesCapabilities.priceListConfigure)(input)
    const { tenantId, priceListId, productId, unitPrice, today, effectiveFrom = today } = decoded

    const change = {
      priceListId: priceListId.toLowerCase(),
      productId: productId.toLowerCase(),
      unitPrice,
    }

    if (effectiveFrom < today) {
      return yield* Effect.fail(new PriceDatePassed({ tenantId, effectiveFrom, today }))
    }

    const [id] = yield* startPrices({
      tenantId,
      effectiveFrom,
      effectiveTo: null,
      changes: [
        decoded.expectedPrice === undefined
          ? change
          : { ...change, expectedPrice: decoded.expectedPrice },
      ],
    }).pipe(
      Effect.catchTag("PriceProductNotFound", () =>
        Effect.fail(new ProductPriceNotFound({ tenantId, productId })),
      ),
    )

    return {
      id: id!,
      priceListId,
      productId,
      effectiveFrom,
      unitPrice: normalizeMoney(unitPrice),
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

    yield* startPrices({
      tenantId,
      effectiveFrom,
      effectiveTo: effectiveTo ?? null,
      // PostgreSQL returns lowercase ids, and stored prices are matched to the change by id.
      changes: decoded.prices.map((price) => ({
        ...price,
        priceListId: price.priceListId.toLowerCase(),
        productId: price.productId.toLowerCase(),
      })),
    })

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

  return { listPriceLists, listPrices, setPrice, savePrices, cancelScheduledPrices }
})
