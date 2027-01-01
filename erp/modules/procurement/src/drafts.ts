import { and, eq, inArray, notInArray } from "drizzle-orm"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import {
  purchaseOrderLines,
  purchaseOrderLineTerms,
  purchaseOrders,
  supplierPrices,
} from "../../../../db/schema/procurement.ts"
import {
  alsoChangedBy,
  Database,
  type DatabaseFailure,
  decideDraftWrite,
  draftWriters,
  formatSignedMinor,
  hashDraftWrite,
  isDatabaseConstraint,
  requireExactMajorToMinor,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import { ApprovalService } from "../../../../framework/modules/approvals/mod.ts"
import type { Principal as PrincipalSchema } from "../../../../framework/modules/auth/mod.ts"
import {
  type AuthorizationDenied,
  AuthorizationService,
  reachingCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { ExchangeRateService } from "../../accounting/mod.ts"
import type { PartyRelationshipNotFound } from "../../party/mod.ts"
import { ProductService } from "../../product/mod.ts"
import { TaxService } from "../../tax/mod.ts"
import { ProcurementCapabilities } from "./capabilities.ts"
import {
  type DraftedPurchaseOrder,
  DraftPurchaseOrderInput,
  PurchaseApprovalSubject,
  PurchaseOrderQueryInput,
} from "./documents-contract.ts"
import {
  type ChangedPurchaseDraft,
  ChangePurchaseDraftInput,
  type PurchaseDraft,
} from "./drafts-contract.ts"
import {
  PurchaseDocumentIdInUse,
  PurchaseDraftChanged,
  PurchaseLineHasDates,
  PurchaseOrderInvalidState,
  PurchaseOrderLineNotFound,
  PurchaseOrderNotFound,
  type SupplierAccountNotFound,
  SupplierPriceCurrencyMismatch,
  SupplierPriceNotFound,
} from "./errors.ts"
import { estimateOrderTax, loadOrderableProducts } from "./order-facts.ts"
import { checkBaseCurrency, lineOrder, lineTermsJoin, requireOrderEntity } from "./store.ts"

type Principal = Schema.Schema.Type<typeof PrincipalSchema>

type Scope = { readonly principal: Principal; readonly tenantId: string }

type PricedOrder = Scope &
  Pick<Schema.Schema.Type<typeof ChangePurchaseDraftInput>, "currency" | "lines"> & {
    readonly supplierAccountId: string
  }

const minor = (value: string) => requireExactMajorToMinor(value, 2)
const major = (value: bigint) => formatSignedMinor(value, 2)
const normalize = (value: string) => major(minor(value))

type QuotedPrice = { readonly unitPrice: string; readonly currency: string | null }

/** A draft line's own unit price, else the supplier price stated in the order's currency. */
const draftUnitPrice = Effect.fn("PurchaseDocumentService.draftUnitPrice")(function* (
  order: PricedOrder,
  line: PricedOrder["lines"][number],
  price: QuotedPrice | undefined,
) {
  if (line.unitPrice !== undefined) return line.unitPrice

  const subject = {
    tenantId: order.tenantId,
    supplierAccountId: order.supplierAccountId,
    productId: line.productId,
  }

  if (price === undefined) return yield* Effect.fail(new SupplierPriceNotFound(subject))

  if (price.currency !== order.currency) {
    return yield* Effect.fail(
      new SupplierPriceCurrencyMismatch({
        ...subject,
        priceCurrency: price.currency,
        currency: order.currency,
      }),
    )
  }

  return price.unitPrice
})

/** The unit price and tax code of each draft line. */
const priceDraftLines = Effect.fn("PurchaseDocumentService.priceDraftLines")(function* (
  order: PricedOrder,
  quoted: ReadonlyArray<QuotedPrice & { readonly productId: string }>,
  defaults: ReadonlyMap<string, string | null>,
) {
  const prices = new Map(quoted.map((row) => [row.productId, row]))
  const lines = []

  for (const line of order.lines) {
    const unitPrice = yield* draftUnitPrice(order, line, prices.get(line.productId))

    lines.push({
      id: line.purchaseOrderLineId ?? uuidv7(),
      productId: line.productId,
      quantity: line.quantity,
      unitPrice: normalize(unitPrice),
      taxCodeId:
        line.taxCodeId === undefined ? (defaults.get(line.productId) ?? null) : line.taxCodeId,
      description: line.description ?? null,
    })
  }

  return lines
})

/** Drafting and changing a purchase order (`PRC-DRAFT-1`, `PRC-DRAFT-2`, `PRC-DRAFT-3`). */
export const makePurchaseDrafts = Effect.fnUntraced(function* (
  loadSupplier: (
    principal: Principal,
    tenantId: string,
    supplierAccountId: string,
  ) => Effect.Effect<
    { readonly legalEntityId: string },
    | AuthorizationDenied
    | DatabaseFailure
    | PartyRelationshipNotFound
    | Schema.SchemaError
    | SupplierAccountNotFound
  >,
) {
  const database = yield* Database
  const reaching = reachingCommand(yield* AuthorizationService)
  const rates = yield* ExchangeRateService
  const approvals = yield* ApprovalService
  const products = yield* ProductService
  const tax = yield* TaxService

  const today = Clock.currentTimeMillis.pipe(
    Effect.map((millis) => new Date(millis).toISOString().slice(0, 10)),
  )

  const isOrder = (tenantId: string, purchaseOrderId: string) =>
    and(eq(purchaseOrders.tenantId, tenantId), eq(purchaseOrders.id, purchaseOrderId))

  const loadDraft = Effect.fnUntraced(function* (
    tenantId: string,
    purchaseOrderId: string,
    hold = false,
  ) {
    const stored = yield* database.transaction(async (tx) => {
      const query = tx
        .select({
          status: purchaseOrders.status,
          supplierAccountId: purchaseOrders.supplierAccountId,
          legalEntityId: purchaseOrders.legalEntityId,
          currency: purchaseOrders.currency,
          total: purchaseOrders.total,
          createdBy: purchaseOrders.createdBy,
          changedBy: purchaseOrders.draftChangedBy,
          revision: purchaseOrders.draftRevision,
          hash: purchaseOrders.draftHash,
        })
        .from(purchaseOrders)
        .where(isOrder(tenantId, purchaseOrderId))

      const [order] = await (hold ? query.for("update") : query)

      if (order === undefined) return undefined

      const lines = await tx
        .select({
          purchaseOrderLineId: purchaseOrderLines.id,
          productId: purchaseOrderLines.itemId,
          quantity: purchaseOrderLines.quantity,
          unitPrice: purchaseOrderLines.unitPrice,
          taxCodeId: purchaseOrderLineTerms.taxCodeId,
          description: purchaseOrderLines.description,
        })
        .from(purchaseOrderLines)
        .leftJoin(purchaseOrderLineTerms, lineTermsJoin)
        .where(
          and(
            eq(purchaseOrderLines.tenantId, tenantId),
            eq(purchaseOrderLines.purchaseOrderId, purchaseOrderId),
          ),
        )
        .orderBy(...lineOrder)

      return { ...order, lines }
    }, "procurement.purchase_order.draft.load")

    if (stored === undefined) {
      return yield* Effect.fail(new PurchaseOrderNotFound({ tenantId, purchaseOrderId }))
    }

    const { supplierAccountId, currency, revision, lines } = stored

    const draft: PurchaseDraft = {
      purchaseOrderId,
      revision,
      supplierAccountId,
      currency,
      total: normalize(stored.total),
      lines: lines.map((line) => ({ ...line, unitPrice: normalize(line.unitPrice) })),
    }

    return { ...stored, draft }
  })

  const requireDraft = (
    tenantId: string,
    purchaseOrderId: string,
    status: PurchaseOrderInvalidState["status"],
  ) =>
    status === "draft"
      ? Effect.void
      : Effect.fail(new PurchaseOrderInvalidState({ tenantId, purchaseOrderId, status }))

  /** Submits the approval request the policy asks for at this total; `approval` is null for none. */
  const submitWhenRequired = Effect.fnUntraced(function* (
    scope: Scope,
    purchaseOrderId: string,
    legalEntityId: string | null,
    total: string,
  ) {
    const subject = {
      ...scope,
      subjectType: PurchaseApprovalSubject,
      legalEntityId,
      amount: total,
      // An order is in the base currency of its legal entity (PRC-CUR-1).
      currency: null,
    }

    const writers = database.query(
      (db) =>
        db
          .select({
            createdBy: purchaseOrders.createdBy,
            changedBy: purchaseOrders.draftChangedBy,
          })
          .from(purchaseOrders)
          .where(isOrder(scope.tenantId, purchaseOrderId)),
      "procurement.purchase_order.drafter",
    )

    const approval = (yield* approvals.isRequired(subject))
      ? yield* approvals.submit({
          ...subject,
          contributors: (yield* writers).flatMap(draftWriters),
          subjectId: purchaseOrderId,
          reason: "Purchase order total exceeds the approval threshold",
        })
      : null

    return { purchaseOrderId, total, approval }
  })

  /** The lines as they are stored, with today's supplier prices, tax codes, and tax. */
  const priceOrder = Effect.fnUntraced(function* (
    order: PricedOrder,
    orderedBefore?: ReadonlySet<string>,
  ) {
    const scope = { principal: order.principal, tenantId: order.tenantId }
    const productIds = [...new Set(order.lines.map((line) => line.productId))]
    const ordered = yield* loadOrderableProducts(products, scope, productIds, orderedBefore)

    const quoted = yield* database.query(
      (db) =>
        db
          .select({
            productId: supplierPrices.productId,
            unitPrice: supplierPrices.unitPrice,
            currency: supplierPrices.currency,
          })
          .from(supplierPrices)
          .where(
            and(
              eq(supplierPrices.tenantId, order.tenantId),
              eq(supplierPrices.supplierAccountId, order.supplierAccountId),
              inArray(supplierPrices.productId, productIds),
            ),
          ),
      "procurement.supplier_price.list",
    )

    const defaults = order.lines.some((line) => line.taxCodeId === undefined)
      ? yield* tax.determineTaxCodes({ ...scope, direction: "purchase", productIds })
      : new Map<string, string | null>()

    const lines = yield* priceDraftLines(order, quoted, defaults)
    const { taxTotal, grandTotal } = yield* estimateOrderTax(tax, scope, yield* today, lines)

    const total = major(
      lines.reduce((amount, line) => amount + minor(line.unitPrice) * BigInt(line.quantity), 0n),
    )

    return {
      total,
      taxTotal,
      grandTotal,
      lines: lines.map((line, index) => ({
        id: line.id,
        taxCodeId: line.taxCodeId,
        values: {
          position: index + 1,
          unitOfMeasure: ordered.get(line.productId)!.unitOfMeasure,
          itemId: line.productId,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          description: line.description,
        },
      })),
    }
  })

  /** A stored order as its draft or its change answered it, with the tax of today. */
  const describe = Effect.fnUntraced(function* (
    scope: Scope,
    { purchaseOrderId, total, lines }: PurchaseDraft,
  ) {
    const { taxTotal, grandTotal } = yield* estimateOrderTax(
      tax,
      scope,
      yield* today,
      lines.map((line) => ({ ...line, id: line.purchaseOrderLineId })),
    )

    const approval = yield* approvals.getForSubject({
      ...scope,
      subjectType: PurchaseApprovalSubject,
      subjectId: purchaseOrderId,
    })

    return { purchaseOrderId, total, taxTotal, grandTotal, approval } satisfies DraftedPurchaseOrder
  })

  /** The order this id names, when this write made it; undefined when nothing has the id. */
  const orderWrittenAs = Effect.fnUntraced(function* (
    scope: Scope,
    purchaseOrderId: string,
    hash: string,
  ) {
    const { tenantId } = scope

    const stored = yield* loadDraft(tenantId, purchaseOrderId).pipe(
      Effect.catchTag("PurchaseOrderNotFound", () => Effect.succeed(undefined)),
    )

    if (stored === undefined) return undefined

    return decideDraftWrite(stored, { revision: 0, hash }) === "repeated"
      ? yield* describe(scope, stored.draft)
      : yield* Effect.fail(new PurchaseDocumentIdInUse({ tenantId, documentId: purchaseOrderId }))
  })

  const draftPurchaseOrder = Effect.fn("PurchaseDocumentService.draftPurchaseOrder")(function* (
    input: Schema.Codec.Encoded<typeof DraftPurchaseOrderInput>,
  ) {
    const { decoded, require } = yield* reaching(
      DraftPurchaseOrderInput,
      ProcurementCapabilities.purchaseOrderCreate,
    )(input)

    const { principal, tenantId, purchaseOrderId = uuidv7(), ...content } = decoded
    const { supplierAccountId, currency } = content
    const scope = { principal, tenantId }
    const { legalEntityId } = yield* loadSupplier(principal, tenantId, supplierAccountId)
    yield* require(legalEntityId)
    const hash = yield* hashDraftWrite(principal.userAccountId, content)

    if (decoded.purchaseOrderId !== undefined) {
      const written = yield* orderWrittenAs(scope, purchaseOrderId, hash)

      if (written !== undefined) return written
    }

    yield* checkBaseCurrency(rates, { ...scope, legalEntityId, currency })
    const { lines, total, taxTotal, grandTotal } = yield* priceOrder(decoded)

    const drafted = yield* database.withTransaction(
      Effect.gen(function* () {
        const stored = yield* database.transaction(async (tx) => {
          const [created] = await tx
            .insert(purchaseOrders)
            .values({
              id: purchaseOrderId,
              tenantId,
              supplierAccountId,
              legalEntityId,
              currency,
              total,
              createdBy: principal.userAccountId,
              draftHash: hash,
            })
            .onConflictDoNothing({ target: purchaseOrders.id })
            .returning({ id: purchaseOrders.id })

          if (created === undefined) return false

          await tx
            .insert(purchaseOrderLines)
            .values(lines.map(({ id, values }) => ({ ...values, id, tenantId, purchaseOrderId })))
          await tx.insert(purchaseOrderLineTerms).values(
            lines.map(({ id, taxCodeId }) => ({
              tenantId,
              purchaseOrderId,
              purchaseOrderLineId: id,
              taxCodeId,
            })),
          )

          return true
        }, "procurement.purchase_order.draft")

        if (!stored) return undefined
        const priced = yield* submitWhenRequired(scope, purchaseOrderId, legalEntityId, total)

        return { ...priced, taxTotal, grandTotal } satisfies DraftedPurchaseOrder
      }),
      "procurement.purchase_order.draft.atomic",
    )

    // Somebody wrote the same id meanwhile, most likely the same request sent twice.
    return (
      drafted ??
      (yield* orderWrittenAs(scope, purchaseOrderId, hash)) ??
      (yield* Effect.fail(new PurchaseDocumentIdInUse({ tenantId, documentId: purchaseOrderId })))
    )
  })

  const getPurchaseDraft = Effect.fn("PurchaseDocumentService.getPurchaseDraft")(function* (
    input: Schema.Codec.Encoded<typeof PurchaseOrderQueryInput>,
  ) {
    const { decoded, ...read } = yield* reaching(
      PurchaseOrderQueryInput,
      ProcurementCapabilities.purchaseOrderRead,
    )(input)

    const { tenantId, purchaseOrderId } = decoded
    yield* requireOrderEntity(database, read, decoded)
    const { status, draft } = yield* loadDraft(tenantId, purchaseOrderId)
    yield* requireDraft(tenantId, purchaseOrderId, status)

    return draft
  })

  const changePurchaseDraft = Effect.fn("PurchaseDocumentService.changePurchaseDraft")(function* (
    input: Schema.Codec.Encoded<typeof ChangePurchaseDraftInput>,
  ) {
    const { decoded, ...reach } = yield* reaching(
      ChangePurchaseDraftInput,
      ProcurementCapabilities.purchaseOrderCreate,
    )(input)

    const { principal, tenantId, purchaseOrderId, revision, ...content } = decoded
    const scope = { principal, tenantId }
    const writtenBy = principal.userAccountId
    const hash = yield* hashDraftWrite(writtenBy, { purchaseOrderId, ...content })
    yield* requireOrderEntity(database, reach, decoded)

    return yield* database
      .withTransaction(
        Effect.gen(function* () {
          const stored = yield* loadDraft(tenantId, purchaseOrderId, true)
          yield* requireDraft(tenantId, purchaseOrderId, stored.status)
          const decision = decideDraftWrite(stored, { revision, hash })

          if (decision === "changed") {
            return yield* Effect.fail(
              new PurchaseDraftChanged({ tenantId, purchaseOrderId, revision: stored.revision }),
            )
          }

          if (decision === "repeated") {
            const { taxTotal, grandTotal, approval } = yield* describe(scope, stored.draft)

            return {
              draft: stored.draft,
              taxTotal,
              grandTotal,
              approval,
            } satisfies ChangedPurchaseDraft
          }

          const { supplierAccountId } = stored
          const known = new Set(stored.lines.map((line) => line.purchaseOrderLineId))
          const kept = decoded.lines.flatMap((line) => line.purchaseOrderLineId ?? [])
          const unknown = kept.find((id, index) => !known.has(id) || kept.indexOf(id) !== index)

          if (unknown !== undefined) {
            return yield* Effect.fail(
              new PurchaseOrderLineNotFound({
                tenantId,
                purchaseOrderId,
                purchaseOrderLineId: unknown,
              }),
            )
          }

          // A draft from before orders recorded their legal entity gets the one of its supplier.
          const legalEntityId =
            stored.legalEntityId ??
            (yield* loadSupplier(principal, tenantId, supplierAccountId)).legalEntityId

          yield* checkBaseCurrency(rates, { ...scope, legalEntityId, currency: decoded.currency })

          const { lines, total, taxTotal, grandTotal } = yield* priceOrder(
            { ...decoded, supplierAccountId },
            new Set(stored.lines.map(({ productId }) => productId)),
          )

          yield* database.transaction(async (tx) => {
            const ofOrder = and(
              eq(purchaseOrderLines.tenantId, tenantId),
              eq(purchaseOrderLines.purchaseOrderId, purchaseOrderId),
            )

            await tx
              .delete(purchaseOrderLineTerms)
              .where(
                and(
                  eq(purchaseOrderLineTerms.tenantId, tenantId),
                  eq(purchaseOrderLineTerms.purchaseOrderId, purchaseOrderId),
                ),
              )
            await tx
              .delete(purchaseOrderLines)
              .where(and(ofOrder, notInArray(purchaseOrderLines.id, kept)))
            // Two lines may trade places, and a place is used once.
            await tx.update(purchaseOrderLines).set({ position: null }).where(ofOrder)

            for (const { id, values } of lines) {
              await (known.has(id)
                ? tx
                    .update(purchaseOrderLines)
                    .set(values)
                    .where(and(ofOrder, eq(purchaseOrderLines.id, id)))
                : tx
                    .insert(purchaseOrderLines)
                    .values({ ...values, id, tenantId, purchaseOrderId }))
            }

            await tx.insert(purchaseOrderLineTerms).values(
              lines.map(({ id, taxCodeId }) => ({
                tenantId,
                purchaseOrderId,
                purchaseOrderLineId: id,
                taxCodeId,
              })),
            )
            await tx
              .update(purchaseOrders)
              .set({
                legalEntityId,
                currency: decoded.currency,
                total,
                draftRevision: stored.revision + 1,
                draftHash: hash,
                draftChangedBy: alsoChangedBy(stored.changedBy, writtenBy),
                updatedAt: new Date(),
              })
              .where(isOrder(tenantId, purchaseOrderId))
          }, "procurement.purchase_order.draft.change")

          yield* approvals.supersedeForSubject({
            ...scope,
            subjectType: PurchaseApprovalSubject,
            subjectId: purchaseOrderId,
          })

          const { approval } = yield* submitWhenRequired(
            scope,
            purchaseOrderId,
            legalEntityId,
            total,
          )

          const { draft } = yield* loadDraft(tenantId, purchaseOrderId)

          return { draft, taxTotal, grandTotal, approval } satisfies ChangedPurchaseDraft
        }),
        "procurement.purchase_order.draft.change.atomic",
      )
      .pipe(
        Effect.mapError((error) =>
          isDatabaseConstraint(error, "purchase_order_line_dates_line_fkey", "23503")
            ? new PurchaseLineHasDates({ tenantId, purchaseOrderId })
            : error,
        ),
      )
  })

  return { submitWhenRequired, draftPurchaseOrder, getPurchaseDraft, changePurchaseDraft }
})
