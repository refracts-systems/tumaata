import { and, asc, eq, inArray, lte, notInArray } from "drizzle-orm"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import {
  customers,
  orderLines,
  orders,
  priceListItems,
  priceLists,
  quotationLines,
  quotations,
} from "../../../../db/schema/sales.ts"
import {
  alsoChangedBy,
  Database,
  type DatabaseFailure,
  type DatabaseService,
  decideDraftWrite,
  hashDraftWrite,
  isDatabaseConstraint,
  omitUndefined,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import { ApprovalService } from "../../../../framework/modules/approvals/mod.ts"
import {
  AuthorizationService,
  reachingCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { requireActiveProducts } from "../../product/mod.ts"
import { TaxService } from "../../tax/mod.ts"
import { SalesCapabilities } from "./capabilities.ts"
import {
  ChangeQuotationDraftInput,
  DraftQuotationInput,
  OrderQueryInput,
  type PartyCustomer,
  QuotationApprovalSubject,
  QuotationCommandInput,
  type QuotationDraft,
  type SalesQuotation,
} from "./documents-contract.ts"
import { ChangeOrderDraftInput, type DraftOperations, type OrderDraft } from "./drafts-contract.ts"
import {
  type CustomerLegalEntityRequired,
  type CustomerNotFound,
  OrderFollowsQuotation,
  OrderLineHasDates,
  OrderLineNotFound,
  ProductPriceNotFound,
  QuotationInvalidState,
  type QuotationNotFound,
  SalesDocumentIdInUse,
  SalesDraftChanged,
  SalesOrderInvalidState,
  SalesOrderNotFound,
  SalesPriceCurrencyConflict,
  SalesPriceCurrencyRequired,
} from "./errors.ts"
import { listedPrices } from "./listed-prices.ts"
import { OrderApprovalSubject, orderPricing } from "./order-approval.ts"
import { requireReadableOrder } from "./order-scope.ts"
import { pricesInEffect } from "./price-plan.ts"
import {
  decideLinePricing,
  LinePricing,
  lineTotal,
  normalizeMoney,
  priceCurrencyConflict,
  sumLineTotals,
} from "./quotation.ts"

type PricedDraft = Pick<
  Schema.Schema.Type<typeof DraftQuotationInput>,
  "principal" | "tenantId" | "today" | "currency" | "lines"
>

/** The change with what names its write, or undefined when it was made already. */
const nextWrite = Effect.fnUntraced(function* (
  stored: { readonly revision: number; readonly hash: string | null },
  asked: {
    readonly tenantId: string
    readonly documentId: string
    readonly revision: number
    readonly hash: string
  },
) {
  const decision = decideDraftWrite(stored, asked)

  if (decision === "changed") {
    const { tenantId, documentId } = asked

    return yield* Effect.fail(
      new SalesDraftChanged({ tenantId, documentId, revision: stored.revision }),
    )
  }

  return decision === "apply"
    ? { draftRevision: stored.revision + 1, draftHash: asked.hash }
    : undefined
})

const readOrderDraft = Effect.fnUntraced(function* (
  database: DatabaseService,
  tenantId: string,
  orderId: string,
) {
  const [order] = yield* database.query(
    (db) =>
      db
        .select({
          status: orders.status,
          revision: orders.draftRevision,
          customerId: orders.customerId,
          quotationId: orders.quotationId,
          currency: orders.currency,
          total: orders.total,
        })
        .from(orders)
        .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId))),
    "sales.order.draft",
  )

  if (order === undefined) return yield* Effect.fail(new SalesOrderNotFound({ tenantId, orderId }))
  const { status, ...draft } = order

  if (status !== "draft") {
    return yield* Effect.fail(new SalesOrderInvalidState({ tenantId, orderId, status }))
  }

  const lines = yield* database.query(
    (db) =>
      db
        .select({
          orderLineId: orderLines.id,
          itemId: orderLines.itemId,
          quantity: orderLines.quantity,
          unitPrice: orderLines.unitPrice,
          description: orderLines.description,
        })
        .from(orderLines)
        .where(and(eq(orderLines.tenantId, tenantId), eq(orderLines.orderId, orderId)))
        .orderBy(asc(orderLines.createdAt), asc(orderLines.id)),
    "sales.order.draft.lines",
  )

  return {
    ...draft,
    orderId,
    total: normalizeMoney(draft.total),
    lines: lines.map((line) => ({ ...line, unitPrice: normalizeMoney(line.unitPrice) })),
  } satisfies OrderDraft
})

/** Changing a draft order, and drafting and changing a quotation (`SAL-DRAFT-1`, `SAL-DRAFT-2`). */
export const makeSalesDrafts = Effect.fnUntraced(function* (load: {
  readonly customer: (
    tenantId: string,
    customerId: string,
  ) => Effect.Effect<
    PartyCustomer,
    CustomerNotFound | CustomerLegalEntityRequired | DatabaseFailure
  >
  readonly quotation: (
    tenantId: string,
    quotationId: string,
    lock: boolean,
  ) => Effect.Effect<SalesQuotation, QuotationNotFound | DatabaseFailure>
}) {
  const database = yield* Database
  const reaching = reachingCommand(yield* AuthorizationService)
  const approvals = yield* ApprovalService
  const tax = yield* TaxService
  const clock = yield* Clock.Clock
  const now = () => new Date(clock.currentTimeMillisUnsafe())

  const getOrderDraft = Effect.fn("SalesDocumentService.getOrderDraft")(function* (
    input: Schema.Codec.Encoded<typeof OrderQueryInput>,
  ) {
    const { decoded, within } = yield* reaching(OrderQueryInput, SalesCapabilities.orderRead)(input)
    yield* requireReadableOrder(database, { ...decoded, within })

    return yield* readOrderDraft(database, decoded.tenantId, decoded.orderId)
  })

  /** The order held for its change. The customer comes first, as when an order is confirmed. */
  const holdDraftOrder = Effect.fnUntraced(function* (tenantId: string, orderId: string) {
    const isOrder = and(eq(orders.tenantId, tenantId), eq(orders.id, orderId))

    const order = yield* database.transaction(async (tx) => {
      await tx
        .select({ id: customers.id })
        .from(orders)
        .innerJoin(
          customers,
          and(eq(customers.tenantId, orders.tenantId), eq(customers.id, orders.customerId)),
        )
        .where(isOrder)
        .for("update", { of: customers })

      const [row] = await tx
        .select({
          status: orders.status,
          customerId: orders.customerId,
          quotationId: orders.quotationId,
          legalEntityId: orders.legalEntityId,
          currency: orders.currency,
          priceBasis: orders.priceBasis,
          revision: orders.draftRevision,
          hash: orders.draftHash,
          changedBy: orders.draftChangedBy,
        })
        .from(orders)
        .where(isOrder)
        .for("update")

      return row
    }, "sales.order.draft.hold")

    return order ?? (yield* Effect.fail(new SalesOrderNotFound({ tenantId, orderId })))
  })

  const changeOrderDraft = Effect.fn("SalesDocumentService.changeOrderDraft")(function* (
    input: Schema.Codec.Encoded<typeof ChangeOrderDraftInput>,
  ) {
    const { decoded, require } = yield* reaching(
      ChangeOrderDraftInput,
      SalesCapabilities.orderCreate,
    )(input)

    const { principal, tenantId, orderId, revision, lines } = decoded
    const writtenBy = principal.userAccountId
    const hash = yield* hashDraftWrite(writtenBy, { orderId, lines })

    return yield* database
      .withTransaction(
        Effect.gen(function* () {
          const order = yield* holdDraftOrder(tenantId, orderId)
          yield* require(order.legalEntityId)
          const { status, quotationId } = order

          if (status !== "draft") {
            return yield* Effect.fail(new SalesOrderInvalidState({ tenantId, orderId, status }))
          }

          if (order.priceBasis === "quotation" && quotationId !== null) {
            return yield* Effect.fail(new OrderFollowsQuotation({ tenantId, orderId, quotationId }))
          }

          const asked = { tenantId, documentId: orderId, revision, hash }
          const write = yield* nextWrite(order, asked)

          if (write === undefined) return yield* readOrderDraft(database, tenantId, orderId)
          const stored = yield* readOrderDraft(database, tenantId, orderId)
          const known = new Set(stored.lines.map(({ orderLineId }) => orderLineId))
          const kept = lines.flatMap(({ orderLineId }) => orderLineId ?? [])
          const unknown = kept.find((id, index) => !known.has(id) || kept.indexOf(id) !== index)

          if (unknown !== undefined) {
            return yield* Effect.fail(
              new OrderLineNotFound({ tenantId, orderId, orderLineId: unknown }),
            )
          }

          // A product that is on the draft already may have been stopped since; only a new one is refused.
          const listedBefore = new Set(stored.lines.map(({ itemId }) => itemId))

          yield* requireActiveProducts(
            database,
            tenantId,
            lines.map(({ itemId }) => itemId).filter((itemId) => !listedBefore.has(itemId)),
          )

          const changedAt = now()

          yield* database.transaction(async (tx) => {
            const listed = await listedPrices(
              tx,
              { tenantId, customerId: order.customerId, currency: order.currency, lines },
              changedAt.toISOString().slice(0, 10),
            )

            await tx
              .delete(orderLines)
              .where(
                and(
                  eq(orderLines.tenantId, tenantId),
                  eq(orderLines.orderId, orderId),
                  notInArray(orderLines.id, kept),
                ),
              )

            for (const { orderLineId, itemId, quantity, unitPrice, description = null } of lines) {
              const values = { itemId, quantity, unitPrice, description }

              await (orderLineId === undefined
                ? tx.insert(orderLines).values({ ...values, id: uuidv7(), tenantId, orderId })
                : tx
                    .update(orderLines)
                    .set(values)
                    .where(and(eq(orderLines.tenantId, tenantId), eq(orderLines.id, orderLineId))))
            }

            await tx
              .update(orders)
              .set({
                ...write,
                ...orderPricing(lines, listed),
                total: sumLineTotals(lines.map((line) => lineTotal(line.unitPrice, line.quantity))),
                draftChangedBy: alsoChangedBy(order.changedBy, writtenBy),
                updatedAt: changedAt,
              })
              .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)))
          }, "sales.order.draft.change")

          yield* approvals.supersedeForSubject({
            principal,
            tenantId,
            subjectType: OrderApprovalSubject.subjectType,
            subjectId: orderId,
          })

          return yield* readOrderDraft(database, tenantId, orderId)
        }),
        "sales.order.draft.change.atomic",
      )
      .pipe(
        Effect.mapError((error) =>
          isDatabaseConstraint(error, "order_line_dates_line_fkey", "23503")
            ? new OrderLineHasDates({ tenantId, orderId })
            : error,
        ),
      )
  })

  const priceQuotation = Effect.fnUntraced(function* (
    decoded: PricedDraft,
    customer: PartyCustomer,
  ) {
    const { principal, tenantId, today } = decoded
    const productIds = [...new Set(decoded.lines.map((line) => line.productId))]

    const listed =
      customer.priceListId === null
        ? []
        : yield* database.query(
            (db) =>
              db
                .select({
                  productId: priceListItems.productId,
                  effectiveFrom: priceListItems.effectiveFrom,
                  effectiveTo: priceListItems.effectiveTo,
                  unitPrice: priceListItems.unitPrice,
                  currency: priceLists.currency,
                })
                .from(priceLists)
                .leftJoin(
                  priceListItems,
                  and(
                    eq(priceListItems.tenantId, priceLists.tenantId),
                    eq(priceListItems.priceListId, priceLists.id),
                    inArray(priceListItems.productId, productIds),
                    lte(priceListItems.effectiveFrom, today),
                  ),
                )
                .where(
                  and(eq(priceLists.tenantId, tenantId), eq(priceLists.id, customer.priceListId!)),
                ),
            "sales.price_list.prices",
          )

    const listedCurrency = listed[0]?.currency
    const conflict = priceCurrencyConflict(decoded.currency, listedCurrency)

    if (conflict !== undefined) return yield* Effect.fail(new SalesPriceCurrencyConflict(conflict))

    const prices = pricesInEffect(listed, today)

    const defaults = decoded.lines.some((line) => line.taxCodeId === undefined)
      ? yield* tax.determineTaxCodes({ principal, tenantId, direction: "sales", productIds })
      : new Map<string, string | null>()

    const lines = []

    for (const line of decoded.lines) {
      const { productId, quantity, description = null } = line
      const pricing = decideLinePricing(line, prices.get(productId), defaults.get(productId))

      if (LinePricing.$is("PriceNotFound")(pricing)) {
        return yield* Effect.fail(new ProductPriceNotFound({ tenantId, productId }))
      }

      const { listPrice, discountPercent, unitPrice, taxCodeId } = pricing

      lines.push({
        id: uuidv7(),
        productId,
        quantity,
        listPrice,
        discountPercent,
        unitPrice,
        taxCodeId,
        description,
        lineTotal: lineTotal(unitPrice, quantity),
      })
    }

    return {
      currency: listedCurrency ?? decoded.currency,
      lines,
      total: sumLineTotals(lines.map((line) => line.lineTotal)),
    }
  })

  const quotationLineRows = (
    tenantId: string,
    quotationId: string,
    lines: SalesQuotation["lines"],
  ) => lines.map(({ lineTotal: _derived, ...line }) => ({ ...line, tenantId, quotationId }))

  /** The quotation this id names, when this write made it; undefined when nothing has the id. */
  const quotationWrittenAs = Effect.fnUntraced(function* (
    tenantId: string,
    quotationId: string,
    hash: string,
  ) {
    const [stored] = yield* database.query(
      (db) =>
        db
          .select({ revision: quotations.draftRevision, hash: quotations.draftHash })
          .from(quotations)
          .where(and(eq(quotations.tenantId, tenantId), eq(quotations.id, quotationId))),
      "sales.quotation.written",
    )

    if (stored === undefined) return undefined

    return decideDraftWrite(stored, { revision: 0, hash }) === "repeated"
      ? yield* load
          .quotation(tenantId, quotationId, false)
          .pipe(Effect.catchTag("QuotationNotFound", () => Effect.succeed(undefined)))
      : yield* Effect.fail(new SalesDocumentIdInUse({ tenantId, documentId: quotationId }))
  })

  const draftQuotation = Effect.fn("SalesDocumentService.draftQuotation")(function* (
    input: Schema.Codec.Encoded<typeof DraftQuotationInput>,
  ) {
    const { decoded, require } = yield* reaching(
      DraftQuotationInput,
      SalesCapabilities.quotationCreate,
    )(input)

    const { principal, today: _today, tenantId, quotationId = uuidv7(), ...content } = decoded
    const customer = yield* load.customer(tenantId, decoded.customerId)
    yield* require(customer.legalEntityId)
    const hash = yield* hashDraftWrite(principal.userAccountId, content)

    if (decoded.quotationId !== undefined) {
      const written = yield* quotationWrittenAs(tenantId, quotationId, hash)

      if (written !== undefined) return written
    }

    yield* requireActiveProducts(database, tenantId, [
      ...new Set(decoded.lines.map(({ productId }) => productId)),
    ])

    const { currency, lines, total } = yield* priceQuotation(decoded, customer)

    if (currency === undefined) return yield* Effect.fail(new SalesPriceCurrencyRequired({}))

    const header = {
      id: quotationId,
      tenantId,
      customerId: customer.id,
      legalEntityId: customer.legalEntityId,
      validUntil: decoded.validUntil,
      currency,
      total,
    }

    const stored = yield* database.transaction(async (tx) => {
      const [created] = await tx
        .insert(quotations)
        .values({ ...header, createdBy: principal.userAccountId, draftHash: hash })
        .onConflictDoNothing({ target: quotations.id })
        .returning({ id: quotations.id })

      if (created === undefined) return false
      await tx.insert(quotationLines).values(quotationLineRows(tenantId, quotationId, lines))

      return true
    }, "sales.quotation.draft")

    // Somebody wrote the same id meanwhile, most likely the same request sent twice.
    return stored
      ? ({ ...header, status: "draft", number: null, lines } satisfies SalesQuotation)
      : ((yield* quotationWrittenAs(tenantId, quotationId, hash)) ??
          (yield* Effect.fail(new SalesDocumentIdInUse({ tenantId, documentId: quotationId }))))
  })

  /** A draft with its revision; `lock` holds it for a change. */
  const loadQuotationDraft = Effect.fnUntraced(function* (
    tenantId: string,
    quotationId: string,
    lock: boolean,
  ) {
    return yield* database.withTransaction(
      Effect.gen(function* () {
        const quotation = yield* load.quotation(tenantId, quotationId, lock)

        const [written] = yield* database.query(
          (db) =>
            db
              .select({
                revision: quotations.draftRevision,
                hash: quotations.draftHash,
                changedBy: quotations.draftChangedBy,
              })
              .from(quotations)
              .where(and(eq(quotations.tenantId, tenantId), eq(quotations.id, quotationId))),
          "sales.quotation.draft.revision",
        )

        return { quotation, ...written! }
      }),
      "sales.quotation.draft.read",
    )
  })

  const requireDraft = ({ tenantId, id, status }: SalesQuotation) =>
    status === "draft"
      ? Effect.void
      : Effect.fail(new QuotationInvalidState({ tenantId, quotationId: id, status }))

  const getQuotationDraft = Effect.fn("SalesDocumentService.getQuotationDraft")(function* (
    input: Schema.Codec.Encoded<typeof QuotationCommandInput>,
  ) {
    const { decoded, require } = yield* reaching(
      QuotationCommandInput,
      SalesCapabilities.quotationRead,
    )(input)

    const { quotation, revision } = yield* loadQuotationDraft(
      decoded.tenantId,
      decoded.quotationId,
      false,
    )

    yield* require(quotation.legalEntityId)
    yield* requireDraft(quotation)

    return { revision, quotation } satisfies QuotationDraft
  })

  const changeQuotationDraft = Effect.fn("SalesDocumentService.changeQuotationDraft")(function* (
    input: Schema.Codec.Encoded<typeof ChangeQuotationDraftInput>,
  ) {
    const { decoded, require } = yield* reaching(
      ChangeQuotationDraftInput,
      SalesCapabilities.quotationCreate,
    )(input)

    const { principal, tenantId, quotationId, revision, today, validUntil, lines } = decoded
    const writtenBy = principal.userAccountId
    const hash = yield* hashDraftWrite(writtenBy, { quotationId, validUntil, lines })

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const stored = yield* loadQuotationDraft(tenantId, quotationId, true)
        const { quotation } = stored
        yield* require(quotation.legalEntityId)
        yield* requireDraft(quotation)

        const asked = { tenantId, documentId: quotationId, revision, hash }
        const write = yield* nextWrite(stored, asked)

        if (write === undefined) {
          return { revision: stored.revision, quotation } satisfies QuotationDraft
        }

        // A product that is on the draft already may have been stopped since; only a new one is refused.
        const quotedBefore = new Set(quotation.lines.map(({ productId }) => productId))

        yield* requireActiveProducts(
          database,
          tenantId,
          lines.map(({ productId }) => productId).filter((id) => !quotedBefore.has(id)),
        )

        const { currency } = quotation

        const priced = yield* priceQuotation(
          { principal, tenantId, today, lines, ...omitUndefined({ currency }) },
          yield* load.customer(tenantId, quotation.customerId),
        )

        yield* database.transaction(async (tx) => {
          await tx
            .delete(quotationLines)
            .where(
              and(
                eq(quotationLines.tenantId, tenantId),
                eq(quotationLines.quotationId, quotationId),
              ),
            )
          await tx
            .insert(quotationLines)
            .values(quotationLineRows(tenantId, quotationId, priced.lines))
          await tx
            .update(quotations)
            .set({
              ...write,
              validUntil,
              total: priced.total,
              draftChangedBy: alsoChangedBy(stored.changedBy, writtenBy),
              updatedAt: now(),
            })
            .where(and(eq(quotations.tenantId, tenantId), eq(quotations.id, quotationId)))
        }, "sales.quotation.draft.change")

        yield* approvals.supersedeForSubject({
          principal,
          tenantId,
          subjectType: QuotationApprovalSubject.subjectType,
          subjectId: quotationId,
        })

        return {
          revision: write.draftRevision,
          quotation: { ...quotation, validUntil, total: priced.total, lines: priced.lines },
        } satisfies QuotationDraft
      }),
      "sales.quotation.draft.change.atomic",
    )
  })

  return {
    draftQuotation,
    getOrderDraft,
    changeOrderDraft,
    getQuotationDraft,
    changeQuotationDraft,
  } satisfies DraftOperations & { readonly draftQuotation: object }
})
