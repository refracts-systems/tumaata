import { and, asc, eq, inArray, isNotNull, sql, sum } from "drizzle-orm"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import {
  purchaseOrderLines,
  purchaseOrderLineTerms,
  purchaseOrders,
  purchaseReceiptLines,
  purchaseReceipts,
  purchaseReturnLines,
  purchaseReturns,
  supplierAccounts,
  supplierPrices,
} from "../../../../db/schema/procurement.ts"
import {
  Database,
  formatSignedMinor,
  isDatabaseConstraint,
  omitUndefined,
  requireExactMajorToMinor,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import { ApprovalService } from "../../../../framework/modules/approvals/mod.ts"
import type { Principal as PrincipalSchema } from "../../../../framework/modules/auth/mod.ts"
import {
  type AuthorizationDenied,
  AuthorizationService,
  reachingCommand,
  reachingWarehouses,
} from "../../../../framework/modules/authorization/mod.ts"
import { NumberingService } from "../../../../framework/modules/numbering/mod.ts"
import { ExchangeRateService, GeneralLedgerService } from "../../accounting/mod.ts"
import { StockKeepingService, type ValuedStockMovement } from "../../inventory/mod.ts"
import { PartyService } from "../../party/mod.ts"
import { ProductNotFound, ProductService } from "../../product/mod.ts"
import { TaxService } from "../../tax/mod.ts"
import { makePipeline } from "./pipeline.ts"
import { makePrintPurchaseOrder } from "./print.ts"
import { ProcurementCapabilities } from "./capabilities.ts"
import { ProcurementService } from "./contract.ts"
import {
  DraftPurchaseOrderInput,
  PurchaseApprovalSubject,
  PurchaseDocumentService,
  type NumberCandidate,
  NumberLookupInput,
  ClosePurchaseRestInput,
  type PurchaseMatching,
  PurchaseOrderQueryInput,
  ReceiveOrdersInput,
  ReceiveValuedInput,
  ReleasePurchaseOrderInput,
  ReturnToSupplierInput,
  ListSupplierPricesInput,
  SetPurchaseOrderCurrencyInput,
  SetSupplierPriceInput,
} from "./documents-contract.ts"
import {
  PurchaseOrderApprovalRequired,
  PurchaseOrderCurrencyRequired,
  PurchaseOrderInvalidState,
  PurchaseOrderNotFound,
  PurchaseReceiptQuantityExceeded,
  PurchaseReturnExceedsReceipt,
  PurchaseDocumentIdInUse,
  ReceiptOrdersOfOneSupplier,
  SupplierAccountNotFound,
  SupplierPriceCurrencyMismatch,
  SupplierPriceNotFound,
} from "./errors.ts"
import { ApprovalCover, decideApprovalCover } from "./order-lifecycle.ts"
import { ReceiptFollowUp } from "./receipt-follow-up.ts"
import { anOrderOfReceipt } from "./receipt-orders.ts"
import { makeFindReferences } from "./references.ts"
import { makePurchaseDates } from "./order-dates.ts"
import { makeArrivalPunctuality } from "./punctuality.ts"
import { closedUnits, closeRestOf, restOf } from "./order-rest.ts"
import { estimateOrderTax, loadOrderableProducts, loadOrderProducts } from "./order-facts.ts"
import {
  checkBaseCurrency,
  lineOrder,
  lineTermsJoin,
  receivingInto,
  requireOrderEntity,
} from "./store.ts"

type Principal = Schema.Schema.Type<typeof PrincipalSchema>

const minor = (value: string) => requireExactMajorToMinor(value, 2)
const major = (value: bigint) => formatSignedMinor(value, 2)
const normalize = (value: string) => major(minor(value))

const orderTotal = (matching: PurchaseMatching) =>
  major(
    matching.lines.reduce(
      (amount, line) => amount + minor(line.unitPrice) * BigInt(line.ordered),
      0n,
    ),
  )

type QuotedPrice = { readonly unitPrice: string; readonly currency: string | null }

/** A draft line's own unit price, else the supplier price stated in the order's currency. */
const draftUnitPrice = Effect.fn("PurchaseDocumentService.draftUnitPrice")(function* (
  order: typeof DraftPurchaseOrderInput.Type,
  line: (typeof DraftPurchaseOrderInput.Type)["lines"][number],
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
  order: typeof DraftPurchaseOrderInput.Type,
  quoted: ReadonlyArray<QuotedPrice & { readonly productId: string }>,
  defaults: ReadonlyMap<string, string | null>,
) {
  const prices = new Map(quoted.map((row) => [row.productId, row]))
  const lines = []

  for (const line of order.lines) {
    const unitPrice = yield* draftUnitPrice(order, line, prices.get(line.productId))

    lines.push({
      id: uuidv7(),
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

type AskedReceipt = Schema.Schema.Type<typeof ReceiveOrdersInput>

type ReturnKey = {
  readonly purchaseOrderId: string
  readonly warehouseId: string
  readonly returnDate: string
}

/** A retry repeats what names the document; anything else under its id is another document. */
const requireSameReturn = (
  requested: ReturnKey & { readonly tenantId: string },
  documentId: string,
  recorded: ReturnKey,
) =>
  recorded.purchaseOrderId === requested.purchaseOrderId &&
  recorded.warehouseId === requested.warehouseId &&
  recorded.returnDate === requested.returnDate
    ? Effect.void
    : Effect.fail(new PurchaseDocumentIdInUse({ tenantId: requested.tenantId, documentId }))

export const makePurchaseDocumentService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const reaching = reachingCommand(authorization)
  const rates = yield* ExchangeRateService
  const approvals = yield* ApprovalService
  const numbering = yield* NumberingService
  const party = yield* PartyService
  const products = yield* ProductService
  const tax = yield* TaxService
  const stock = yield* StockKeepingService
  const procurement = yield* ProcurementService
  const ledger = yield* GeneralLedgerService
  const followReceipt = yield* ReceiptFollowUp

  const loadSupplier = (principal: Principal, tenantId: string, supplierAccountId: string) =>
    Effect.gen(function* () {
      const account = (yield* database.query(
        (db) =>
          db
            .select({ relationshipId: supplierAccounts.supplierRelationshipId })
            .from(supplierAccounts)
            .where(
              and(
                eq(supplierAccounts.tenantId, tenantId),
                eq(supplierAccounts.id, supplierAccountId),
              ),
            ),
        "procurement.supplier_account.get",
      ))[0]

      if (account === undefined) {
        return yield* Effect.fail(new SupplierAccountNotFound({ tenantId, supplierAccountId }))
      }

      const relationship = yield* party.getRelationship({
        principal,
        tenantId,
        relationshipId: account.relationshipId,
      })

      return { partyId: relationship.partyId, legalEntityId: relationship.legalEntityId }
    })

  const loadMatching = (
    principal: Principal,
    tenantId: string,
    purchaseOrderId: string,
    lock = false,
  ) =>
    Effect.gen(function* () {
      const loaded = yield* database.transaction(async (tx) => {
        const query = tx
          .select({
            id: purchaseOrders.id,
            status: purchaseOrders.status,
            supplierAccountId: purchaseOrders.supplierAccountId,
            currency: purchaseOrders.currency,
            legalEntityId: purchaseOrders.legalEntityId,
            total: sql<string>`coalesce(${purchaseOrders.grandTotal}, ${purchaseOrders.total})::text`,
          })
          .from(purchaseOrders)
          .where(and(eq(purchaseOrders.tenantId, tenantId), eq(purchaseOrders.id, purchaseOrderId)))

        const order = (await (lock ? query.for("update") : query))[0]

        if (order === undefined) return undefined

        const lines = await tx
          .select({
            purchaseOrderLineId: purchaseOrderLines.id,
            productId: purchaseOrderLines.itemId,
            ordered: purchaseOrderLines.quantity,
            closed: sql<string>`${closedUnits}::text`,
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

        const received = await tx
          .select({
            lineId: purchaseReceiptLines.purchaseOrderLineId,
            quantity: sum(purchaseReceiptLines.quantity),
          })
          .from(purchaseReceiptLines)
          .where(
            and(
              eq(purchaseReceiptLines.tenantId, tenantId),
              eq(purchaseReceiptLines.purchaseOrderId, purchaseOrderId),
            ),
          )
          .groupBy(purchaseReceiptLines.purchaseOrderLineId)

        const returned = await tx
          .select({
            lineId: purchaseReturnLines.purchaseOrderLineId,
            quantity: sum(purchaseReturnLines.quantity),
          })
          .from(purchaseReturnLines)
          .where(
            and(
              eq(purchaseReturnLines.tenantId, tenantId),
              eq(purchaseReturnLines.purchaseOrderId, purchaseOrderId),
            ),
          )
          .groupBy(purchaseReturnLines.purchaseOrderLineId)

        return { order, lines, received, returned }
      }, "procurement.matching.load")

      if (loaded === undefined) {
        return yield* Effect.fail(new PurchaseOrderNotFound({ tenantId, purchaseOrderId }))
      }

      const supplier = yield* loadSupplier(
        principal,
        tenantId,
        loaded.order.supplierAccountId,
      ).pipe(Effect.catchTag("SupplierAccountNotFound", (error) => Effect.die(error)))

      const receivedBy = new Map(loaded.received.map((row) => [row.lineId, row.quantity ?? "0"]))
      const returnedBy = new Map(loaded.returned.map((row) => [row.lineId, row.quantity ?? "0"]))

      return {
        purchaseOrderId,
        supplierAccountId: loaded.order.supplierAccountId,
        total: loaded.order.total,
        partyId: supplier.partyId,
        // The entity recorded on the order; an older confirmed order has none.
        legalEntityId: loaded.order.legalEntityId ?? supplier.legalEntityId,
        status: loaded.order.status,
        currency: loaded.order.currency,
        lines: loaded.lines.map((line) => ({
          purchaseOrderLineId: line.purchaseOrderLineId,
          productId: line.productId,
          ordered: line.ordered,
          closed: line.closed,
          received: receivedBy.get(line.purchaseOrderLineId) ?? "0",
          returned: returnedBy.get(line.purchaseOrderLineId) ?? "0",
          unitPrice: normalize(line.unitPrice),
          taxCodeId: line.taxCodeId ?? null,
          description: line.description,
        })),
      } satisfies PurchaseMatching
    })

  /** A draft's currency, checked before its total is compared with an approval threshold. */
  const checkOrderCurrency = Effect.fnUntraced(function* (
    scope: { readonly principal: Principal; readonly tenantId: string },
    matching: PurchaseMatching,
  ) {
    const { purchaseOrderId, legalEntityId, currency } = matching

    if (currency === null) {
      return yield* Effect.fail(
        new PurchaseOrderCurrencyRequired({ tenantId: scope.tenantId, purchaseOrderId }),
      )
    }

    yield* checkBaseCurrency(rates, { ...scope, legalEntityId, currency })
  })

  /** Refuses a supplier of a legal entity out of reach; one that does not exist is left to the caller. */
  const requireSupplier = Effect.fnUntraced(function* (
    require: (legalEntityId: string | null) => Effect.Effect<void, AuthorizationDenied>,
    supplier: { readonly tenantId: string; readonly supplierAccountId: string },
  ) {
    const [account] = yield* database.query(
      (db) =>
        db
          .select({ legalEntityId: supplierAccounts.legalEntityId })
          .from(supplierAccounts)
          .where(
            and(
              eq(supplierAccounts.tenantId, supplier.tenantId),
              eq(supplierAccounts.id, supplier.supplierAccountId),
            ),
          ),
      "procurement.supplier_price.legal_entity",
    )

    if (account !== undefined) yield* require(account.legalEntityId)
  })

  const listSupplierPrices = Effect.fn("PurchaseDocumentService.listSupplierPrices")(function* (
    input: Schema.Codec.Encoded<typeof ListSupplierPricesInput>,
  ) {
    const { decoded, require } = yield* reaching(
      ListSupplierPricesInput,
      ProcurementCapabilities.supplierPriceRead,
    )(input)

    // Refused rather than empty: an empty list would read as a supplier without prices.
    yield* requireSupplier(require, decoded)

    return yield* database.query(
      (db) =>
        db
          .select({
            supplierAccountId: supplierPrices.supplierAccountId,
            productId: supplierPrices.productId,
            unitPrice: supplierPrices.unitPrice,
            currency: supplierPrices.currency,
          })
          .from(supplierPrices)
          .where(
            and(
              eq(supplierPrices.tenantId, decoded.tenantId),
              eq(supplierPrices.supplierAccountId, decoded.supplierAccountId),
            ),
          )
          .orderBy(asc(supplierPrices.productId))
          .limit(500),
      "procurement.supplier_price.list",
    )
  })

  const listPurchaseReturns = Effect.fn("PurchaseDocumentService.listPurchaseReturns")(function* (
    input: Schema.Codec.Encoded<typeof PurchaseOrderQueryInput>,
  ) {
    const { decoded, ...read } = yield* reaching(
      PurchaseOrderQueryInput,
      ProcurementCapabilities.purchaseOrderRead,
    )(input)

    yield* requireOrderEntity(database, read, decoded)

    return yield* database.query(
      (db) =>
        db
          .select({
            id: purchaseReturns.id,
            purchaseOrderId: purchaseReturns.purchaseOrderId,
            number: purchaseReturns.number,
            returnDate: purchaseReturns.returnDate,
          })
          .from(purchaseReturns)
          .where(
            and(
              eq(purchaseReturns.tenantId, decoded.tenantId),
              eq(purchaseReturns.purchaseOrderId, decoded.purchaseOrderId),
            ),
          )
          .orderBy(asc(purchaseReturns.returnDate), asc(purchaseReturns.number))
          .limit(200),
      "procurement.purchase_return.list",
    )
  })

  const setSupplierPrice = Effect.fn("PurchaseDocumentService.setSupplierPrice")(function* (
    input: Schema.Codec.Encoded<typeof SetSupplierPriceInput>,
  ) {
    const { decoded, require } = yield* reaching(
      SetSupplierPriceInput,
      ProcurementCapabilities.supplierPriceConfigure,
    )(input)

    yield* requireSupplier(require, decoded)

    yield* database
      .query(
        (db) =>
          db
            .insert(supplierPrices)
            .values({
              tenantId: decoded.tenantId,
              supplierAccountId: decoded.supplierAccountId,
              productId: decoded.productId,
              unitPrice: decoded.unitPrice,
              currency: decoded.currency,
            })
            .onConflictDoUpdate({
              target: [
                supplierPrices.tenantId,
                supplierPrices.supplierAccountId,
                supplierPrices.productId,
              ],
              set: {
                unitPrice: decoded.unitPrice,
                currency: decoded.currency,
                updatedAt: new Date(),
              },
            }),
        "procurement.supplier_price.set",
      )
      .pipe(
        Effect.mapError((error) => {
          if (isDatabaseConstraint(error, "supplier_prices_supplier_account_fkey", "23503")) {
            return new SupplierAccountNotFound({
              tenantId: decoded.tenantId,
              supplierAccountId: decoded.supplierAccountId,
            })
          }

          if (isDatabaseConstraint(error, "supplier_prices_product_fkey", "23503")) {
            return new ProductNotFound({ tenantId: decoded.tenantId, productId: decoded.productId })
          }

          return error
        }),
      )

    return {
      supplierAccountId: decoded.supplierAccountId,
      productId: decoded.productId,
      unitPrice: normalize(decoded.unitPrice),
      currency: decoded.currency,
    }
  })

  /** Submits the approval request the policy asks for at this total; `approval` is null for none. */
  const submitWhenRequired = Effect.fnUntraced(function* (
    scope: { readonly principal: Principal; readonly tenantId: string },
    purchaseOrderId: string,
    legalEntityId: string | null,
    total: string,
  ) {
    const subject = { ...scope, subjectType: PurchaseApprovalSubject, amount: total }

    const drafterOf = database.query(
      (db) =>
        db
          .select({ createdBy: purchaseOrders.createdBy })
          .from(purchaseOrders)
          .where(
            and(
              eq(purchaseOrders.tenantId, scope.tenantId),
              eq(purchaseOrders.id, purchaseOrderId),
              isNotNull(purchaseOrders.createdBy),
            ),
          ),
      "procurement.purchase_order.drafter",
    )

    const approval = (yield* approvals.isRequired(subject))
      ? yield* approvals.submit({
          ...subject,
          contributors: (yield* drafterOf).map(({ createdBy }) => createdBy!),
          subjectId: purchaseOrderId,
          legalEntityId,
          reason: "Purchase order total exceeds the approval threshold",
        })
      : null

    return { purchaseOrderId, total, approval }
  })

  const draftPurchaseOrder = Effect.fn("PurchaseDocumentService.draftPurchaseOrder")(function* (
    input: Schema.Codec.Encoded<typeof DraftPurchaseOrderInput>,
  ) {
    const { decoded, require } = yield* reaching(
      DraftPurchaseOrderInput,
      ProcurementCapabilities.purchaseOrderCreate,
    )(input)

    const scope = { principal: decoded.principal, tenantId: decoded.tenantId }

    const { legalEntityId } = yield* loadSupplier(
      decoded.principal,
      decoded.tenantId,
      decoded.supplierAccountId,
    )

    yield* require(legalEntityId)
    yield* checkBaseCurrency(rates, { ...scope, legalEntityId, currency: decoded.currency })

    const productIds = [...new Set(decoded.lines.map((line) => line.productId))]

    const ordered = yield* loadOrderableProducts(products, scope, productIds)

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
              eq(supplierPrices.tenantId, decoded.tenantId),
              eq(supplierPrices.supplierAccountId, decoded.supplierAccountId),
              inArray(supplierPrices.productId, productIds),
            ),
          ),
      "procurement.supplier_price.list",
    )

    const defaults = decoded.lines.some((line) => line.taxCodeId === undefined)
      ? yield* tax.determineTaxCodes({ ...scope, direction: "purchase", productIds })
      : new Map<string, string | null>()

    const lines = yield* priceDraftLines(decoded, quoted, defaults)

    const today = new Date(yield* Clock.currentTimeMillis).toISOString().slice(0, 10)
    const { taxTotal, grandTotal } = yield* estimateOrderTax(tax, scope, today, lines)

    const total = major(
      lines.reduce((amount, line) => amount + minor(line.unitPrice) * BigInt(line.quantity), 0n),
    )

    const purchaseOrderId = uuidv7()

    return yield* database.withTransaction(
      Effect.gen(function* () {
        yield* database.transaction(async (tx) => {
          await tx.insert(purchaseOrders).values({
            id: purchaseOrderId,
            tenantId: decoded.tenantId,
            supplierAccountId: decoded.supplierAccountId,
            legalEntityId,
            currency: decoded.currency,
            total,
            createdBy: decoded.principal.userAccountId,
          })
          await tx.insert(purchaseOrderLines).values(
            lines.map((line, index) => ({
              id: line.id,
              tenantId: decoded.tenantId,
              purchaseOrderId,
              position: index + 1,
              unitOfMeasure: ordered.get(line.productId)!.unitOfMeasure,
              itemId: line.productId,
              quantity: line.quantity,
              unitPrice: line.unitPrice,
              description: line.description,
            })),
          )
          await tx.insert(purchaseOrderLineTerms).values(
            lines.map((line) => ({
              tenantId: decoded.tenantId,
              purchaseOrderId,
              purchaseOrderLineId: line.id,
              taxCodeId: line.taxCodeId,
            })),
          )
        }, "procurement.purchase_order.draft")

        const priced = yield* submitWhenRequired(scope, purchaseOrderId, legalEntityId, total)

        return { ...priced, taxTotal, grandTotal }
      }),
      "procurement.purchase_order.draft.atomic",
    )
  })

  const requestPurchaseApproval = Effect.fn("PurchaseDocumentService.requestPurchaseApproval")(
    function* (input: Schema.Codec.Encoded<typeof PurchaseOrderQueryInput>) {
      const { decoded, ...reach } = yield* reaching(
        PurchaseOrderQueryInput,
        ProcurementCapabilities.purchaseOrderCreate,
      )(input)

      const { principal, tenantId, purchaseOrderId } = decoded

      return yield* database.withTransaction(
        Effect.gen(function* () {
          yield* requireOrderEntity(database, reach, decoded)
          const matching = yield* loadMatching(principal, tenantId, purchaseOrderId, true)

          if (matching.status !== "draft") {
            return yield* Effect.fail(
              new PurchaseOrderInvalidState({ tenantId, purchaseOrderId, status: matching.status }),
            )
          }

          yield* checkOrderCurrency({ principal, tenantId }, matching)

          return yield* submitWhenRequired(
            { principal, tenantId },
            purchaseOrderId,
            matching.legalEntityId,
            orderTotal(matching),
          )
        }),
        "procurement.purchase_order.approval.atomic",
      )
    },
  )

  const releasePurchaseOrder = Effect.fn("PurchaseDocumentService.releasePurchaseOrder")(function* (
    input: Schema.Codec.Encoded<typeof ReleasePurchaseOrderInput>,
  ) {
    const { decoded, ...reach } = yield* reaching(
      ReleasePurchaseOrderInput,
      ProcurementCapabilities.purchaseOrderConfirm,
    )(input)

    yield* requireOrderEntity(database, reach, decoded)

    const scope = { principal: decoded.principal, tenantId: decoded.tenantId }

    const matching = yield* loadMatching(
      decoded.principal,
      decoded.tenantId,
      decoded.purchaseOrderId,
    )

    // A retry of a release that is done, also of an order that never recorded a currency, goes
    // straight to the idempotent confirmation.
    if (matching.status === "draft") yield* checkOrderCurrency(scope, matching)

    const total = orderTotal(matching)

    const required = yield* approvals.isRequired({
      ...scope,
      subjectType: PurchaseApprovalSubject,
      amount: total,
    })

    if (required) {
      const approval = yield* approvals.getForSubject({
        ...scope,
        subjectType: PurchaseApprovalSubject,
        subjectId: decoded.purchaseOrderId,
      })

      // Release checks that the approval is at least the total; confirmPurchaseOrder, which runs
      // next, refuses one for more (ADR-0125).
      const passes = ApprovalCover.$match(decideApprovalCover(approval, total), {
        Covered: () => true,
        Missing: () => false,
        NotCovered: ({ excess }) => excess,
      })

      if (!passes) {
        return yield* Effect.fail(
          new PurchaseOrderApprovalRequired({
            tenantId: decoded.tenantId,
            purchaseOrderId: decoded.purchaseOrderId,
            status: approval?.status ?? "missing",
          }),
        )
      }
    }

    yield* procurement.confirmPurchaseOrder({
      ...scope,
      purchaseOrderId: decoded.purchaseOrderId,
      idempotencyKey: decoded.idempotencyKey,
    })

    return yield* loadMatching(decoded.principal, decoded.tenantId, decoded.purchaseOrderId)
  })

  const setPurchaseOrderCurrency = Effect.fn("PurchaseDocumentService.setPurchaseOrderCurrency")(
    function* (input: Schema.Codec.Encoded<typeof SetPurchaseOrderCurrencyInput>) {
      const { decoded, ...reach } = yield* reaching(
        SetPurchaseOrderCurrencyInput,
        ProcurementCapabilities.purchaseOrderCreate,
      )(input)

      const { principal, tenantId, purchaseOrderId, currency } = decoded

      return yield* database.withTransaction(
        Effect.gen(function* () {
          yield* requireOrderEntity(database, reach, decoded)
          const matching = yield* loadMatching(principal, tenantId, purchaseOrderId, true)

          if (matching.status !== "draft") {
            return yield* Effect.fail(
              new PurchaseOrderInvalidState({ tenantId, purchaseOrderId, status: matching.status }),
            )
          }

          const { legalEntityId } = matching
          yield* checkBaseCurrency(rates, { principal, tenantId, legalEntityId, currency })

          // The legal entity too: a draft written by a server from before this change has none.
          yield* database.query(
            (db) =>
              db
                .update(purchaseOrders)
                .set({ currency, legalEntityId, updatedAt: new Date() })
                .where(
                  and(
                    eq(purchaseOrders.tenantId, tenantId),
                    eq(purchaseOrders.id, purchaseOrderId),
                  ),
                ),
            "procurement.purchase_order.currency",
          )

          return { ...matching, currency }
        }),
        "procurement.purchase_order.currency.atomic",
      )
    },
  )

  const findByNumber = Effect.fn("PurchaseDocumentService.findByNumber")(function* (
    input: Schema.Codec.Encoded<typeof NumberLookupInput>,
  ) {
    const { decoded, within } = yield* reaching(
      NumberLookupInput,
      ProcurementCapabilities.purchaseOrderRead,
    )(input)

    const { tenantId, number } = decoded

    return yield* database.transaction(async (tx): Promise<ReadonlyArray<NumberCandidate>> => {
      const ordered = await tx
        .select({ id: purchaseOrders.id, legalEntityId: purchaseOrders.legalEntityId })
        .from(purchaseOrders)
        .where(
          and(
            eq(purchaseOrders.tenantId, tenantId),
            eq(purchaseOrders.number, number),
            within(purchaseOrders.legalEntityId),
          ),
        )
        .limit(20)

      // A return belongs to the legal entity of its purchase order.
      const returned = await tx
        .select({ id: purchaseReturns.id, legalEntityId: purchaseOrders.legalEntityId })
        .from(purchaseReturns)
        .innerJoin(
          purchaseOrders,
          and(
            eq(purchaseOrders.tenantId, purchaseReturns.tenantId),
            eq(purchaseOrders.id, purchaseReturns.purchaseOrderId),
          ),
        )
        .where(
          and(
            eq(purchaseReturns.tenantId, tenantId),
            eq(purchaseReturns.number, number),
            within(purchaseOrders.legalEntityId),
          ),
        )
        .limit(20)

      // A receipt belongs to the legal entity of its purchase order.
      const received = await tx
        .select({ id: purchaseReceipts.id, legalEntityId: purchaseOrders.legalEntityId })
        .from(purchaseReceipts)
        .innerJoin(
          purchaseOrders,
          and(eq(purchaseOrders.tenantId, purchaseReceipts.tenantId), anOrderOfReceipt),
        )
        .where(
          and(
            eq(purchaseReceipts.tenantId, tenantId),
            eq(purchaseReceipts.number, number),
            within(purchaseOrders.legalEntityId),
          ),
        )
        .limit(20)

      return [
        ...ordered.map((row) => ({ type: "procurement.purchase_order" as const, ...row })),
        ...received.map((row) => ({ type: "procurement.receipt" as const, ...row })),
        ...returned.map((row) => ({ type: "procurement.return" as const, ...row })),
      ].flatMap((row) =>
        row.legalEntityId === null ? [] : [{ ...row, number, legalEntityId: row.legalEntityId }],
      )
    }, "procurement.number.lookup")
  })

  const getMatching = Effect.fn("PurchaseDocumentService.getMatching")(function* (
    input: Schema.Codec.Encoded<typeof PurchaseOrderQueryInput>,
  ) {
    const { decoded, ...read } = yield* reaching(
      PurchaseOrderQueryInput,
      ProcurementCapabilities.purchaseOrderRead,
    )(input)

    yield* requireOrderEntity(database, read, decoded)

    return yield* loadMatching(decoded.principal, decoded.tenantId, decoded.purchaseOrderId)
  })

  const closePurchaseRest = Effect.fn("PurchaseDocumentService.closePurchaseRest")(function* (
    input: Schema.Codec.Encoded<typeof ClosePurchaseRestInput>,
  ) {
    const { decoded, ...change } = yield* reaching(
      ClosePurchaseRestInput,
      ProcurementCapabilities.purchaseOrderCancel,
    )(input)

    const { principal, tenantId, purchaseOrderId } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        yield* requireOrderEntity(database, change, decoded)
        // Holding the order makes a receipt and the closing of its rest wait for each other.
        yield* closeRestOf(
          database,
          yield* loadMatching(principal, tenantId, purchaseOrderId, true),
          decoded,
        )

        return yield* loadMatching(principal, tenantId, purchaseOrderId)
      }),
      "procurement.purchase_order_rest.atomic",
    )
  })

  /** The lines of one order that a receipt may still take, or why it may not. */
  const receivableLines = Effect.fnUntraced(function* (
    { principal, tenantId }: AskedReceipt,
    { purchaseOrderId, lines }: AskedReceipt["orders"][number],
    matching: PurchaseMatching,
  ) {
    if (matching.status !== "confirmed") {
      return yield* Effect.fail(
        new PurchaseOrderInvalidState({ tenantId, purchaseOrderId, status: matching.status }),
      )
    }

    const byLine = new Map(matching.lines.map((line) => [line.purchaseOrderLineId, line]))

    return yield* Effect.forEach(lines, ({ purchaseOrderLineId, quantity }) =>
      Effect.gen(function* () {
        const line = byLine.get(purchaseOrderLineId)

        if (line === undefined || BigInt(quantity) > restOf(line)) {
          return yield* Effect.fail(
            new PurchaseReceiptQuantityExceeded({
              tenantId,
              purchaseOrderId,
              purchaseOrderLineId,
              ordered: line?.ordered ?? "1",
              received: line?.received ?? "0",
              requested: quantity,
            }),
          )
        }

        const { unitOfMeasure } = yield* products.getProduct({
          principal,
          tenantId,
          productId: line.productId,
        })

        return {
          purchaseOrderId,
          purchaseOrderLineId,
          itemId: line.productId,
          quantity,
          unitOfMeasure,
        }
      }),
    )
  })

  /** Validates and records receipt evidence; the database guard also caps received quantity. */
  const recordReceipt = (
    receipt: AskedReceipt,
    receiptId: string,
    matchings: ReadonlyMap<string, PurchaseMatching>,
    number: string,
  ) =>
    Effect.gen(function* () {
      const lines = yield* Effect.forEach(receipt.orders, (order) =>
        receivableLines(receipt, order, matchings.get(order.purchaseOrderId)!),
      )

      yield* database.transaction(async (tx) => {
        await tx.insert(purchaseReceipts).values({
          id: receiptId,
          tenantId: receipt.tenantId,
          // One order is named here too; several are named by the lines alone (PRC-VRCPT-2).
          purchaseOrderId: receipt.orders.length === 1 ? receipt.orders[0]!.purchaseOrderId : null,
          warehouseId: receipt.warehouseId,
          idempotencyKey: `valued:${receiptId}`,
          number,
          receivedOn: receipt.receiptDate,
        })
        await tx
          .insert(purchaseReceiptLines)
          .values(lines.flat().map((line) => ({ ...line, tenantId: receipt.tenantId, receiptId })))
      }, "procurement.receipt.record")
    })

  type Scope = { readonly principal: Principal; readonly tenantId: string }

  /** Only a stockable product goes through Inventory; a service or supplies are an expense. */
  const splitLines = Effect.fnUntraced(function* <
    Requested extends { readonly purchaseOrderLineId: string; readonly quantity: string },
  >(
    scope: Scope,
    byLine: ReadonlyMap<string, PurchaseMatching["lines"][number]>,
    requested: ReadonlyArray<Requested>,
  ) {
    const lines = requested.map((one) => ({
      requested: one,
      line: byLine.get(one.purchaseOrderLineId)!,
    }))

    const known = yield* loadOrderProducts(
      products,
      scope,
      lines.map(({ line }) => line.productId),
    )

    const isStocked = ({ line }: (typeof lines)[number]) =>
      known.get(line.productId)!.type === "stockable"

    return {
      stocked: lines.filter(isStocked),
      expensed: lines.filter((line) => !isStocked(line)),
    }
  })

  /** Moves the stocked lines; a document of services alone moves nothing. */
  const moveStocked = <Line, E, R>(
    lines: ReadonlyArray<Line>,
    move: (lines: ReadonlyArray<Line>) => Effect.Effect<ValuedStockMovement, E, R>,
  ): Effect.Effect<ValuedStockMovement | null, E, R> =>
    lines.length === 0 ? Effect.succeed(null) : move(lines)

  /** Puts what is not kept in stock on its expense account at the purchase price, or takes it off. */
  const postExpense = Effect.fnUntraced(function* (
    input: Scope & {
      readonly legalEntityId: string
      readonly postingDate: string
      readonly source: { readonly type: string; readonly id: string }
      readonly number: string
      readonly lines: ReadonlyArray<{
        readonly line: PurchaseMatching["lines"][number]
        readonly requested: { readonly quantity: string }
      }>
      readonly returned: boolean
    },
  ) {
    const { lines, returned, source, number, ...entry } = input

    const costs = lines.flatMap(({ line, requested }) => {
      const cost = minor(line.unitPrice) * BigInt(requested.quantity)

      return cost === 0n ? [] : [{ productId: line.productId, cost }]
    })

    if (costs.length === 0) return

    const amounts = (amount: bigint, debit: boolean) =>
      debit ? { debit: major(amount), credit: "0" } : { debit: "0", credit: major(amount) }

    yield* ledger.postDocumentEntry({
      ...entry,
      reference: `${source.type}/${source.id}/expense`,
      description: number,
      source,
      lines: [
        ...costs.map(({ productId, cost }) => ({
          role: "operating_expense" as const,
          productId,
          ...amounts(cost, !returned),
        })),
        {
          role: "goods_received_not_invoiced" as const,
          ...amounts(
            costs.reduce((sum, { cost }) => sum + cost, 0n),
            returned,
          ),
        },
      ],
    })
  })

  /** The recorded receipt with this id, whose orders are those of its lines. */
  const recordedReceipt = Effect.fnUntraced(function* (tenantId: string, receiptId: string) {
    const rows = yield* database.query(
      (db) =>
        db
          .selectDistinct({
            warehouseId: purchaseReceipts.warehouseId,
            purchaseOrderId: purchaseReceiptLines.purchaseOrderId,
          })
          .from(purchaseReceipts)
          .innerJoin(
            purchaseReceiptLines,
            and(
              eq(purchaseReceiptLines.tenantId, purchaseReceipts.tenantId),
              eq(purchaseReceiptLines.receiptId, purchaseReceipts.id),
            ),
          )
          .where(and(eq(purchaseReceipts.tenantId, tenantId), eq(purchaseReceipts.id, receiptId))),
      "procurement.receipt.get",
    )

    return rows[0] === undefined
      ? undefined
      : {
          warehouseId: rows[0].warehouseId,
          purchaseOrderIds: rows.map((row) => row.purchaseOrderId),
        }
  })

  /** Every order, locked in one order of ids, so that two receipts that share orders wait for each other. */
  const lockOrders = Effect.fnUntraced(function* ({ principal, tenantId, orders }: AskedReceipt) {
    const matchings = new Map<string, PurchaseMatching>()

    for (const id of orders.map((order) => order.purchaseOrderId).toSorted()) {
      matchings.set(id, yield* loadMatching(principal, tenantId, id, true))
    }

    const first = matchings.get(orders[0]!.purchaseOrderId)!

    // A supplier account is one supplier in one legal entity.
    const other = orders.find(
      ({ purchaseOrderId }) =>
        matchings.get(purchaseOrderId)!.supplierAccountId !== first.supplierAccountId,
    )

    if (other !== undefined) {
      return yield* Effect.fail(
        new ReceiptOrdersOfOneSupplier({ tenantId, purchaseOrderId: other.purchaseOrderId }),
      )
    }

    return { matchings, first }
  })

  /** Receives what one truck brings, for one order or several, under one number. */
  const receive = (receipt: AskedReceipt, reach: Parameters<typeof receivingInto>[0]) => {
    const { principal, tenantId, warehouseId, receiptDate, orders } = receipt
    const scope = { principal, tenantId }
    const purchaseOrderIds = orders.map((order) => order.purchaseOrderId)

    const requireReach = (into: string, ids: ReadonlyArray<string>) =>
      Effect.forEach(
        ids,
        (purchaseOrderId) =>
          requireOrderEntity(database, receivingInto(reach, into), { tenantId, purchaseOrderId }),
        { discard: true },
      )

    return database.withTransaction(
      Effect.gen(function* () {
        yield* requireReach(warehouseId, purchaseOrderIds)

        const receiptId = receipt.receiptId ?? uuidv7()
        const source = { type: "procurement.receipt", id: receiptId }
        const recorded = yield* recordedReceipt(tenantId, receiptId)

        if (recorded !== undefined) {
          // The caller chose the id, so it may name a receipt of an order in another entity.
          yield* requireReach(recorded.warehouseId, recorded.purchaseOrderIds)

          if (
            recorded.warehouseId !== warehouseId ||
            recorded.purchaseOrderIds.length !== orders.length ||
            !recorded.purchaseOrderIds.every((id) => purchaseOrderIds.includes(id))
          ) {
            return yield* Effect.fail(
              new PurchaseDocumentIdInUse({ tenantId, documentId: receiptId }),
            )
          }
        }

        const { matchings, first } = yield* lockOrders(receipt)

        const byLine = new Map(
          [...matchings.values()].flatMap((matching) =>
            matching.lines.map((line) => [line.purchaseOrderLineId, line] as const),
          ),
        )

        // The number is issued with the receipt and kept on it, so it can be found by number; a
        // replay is given the number it already holds.
        const allocated = yield* numbering
          .allocate({
            tenantId,
            scopeId: first.legalEntityId,
            documentType: "procurement.receipt",
            documentId: receiptId,
            documentDate: receiptDate,
            prefix: "GR/",
          })
          .pipe(Effect.catchTag("SchemaError", (error) => Effect.die(error)))

        if (recorded === undefined) {
          yield* recordReceipt(receipt, receiptId, matchings, allocated.number)
        }

        const { stocked, expensed } = yield* splitLines(
          scope,
          byLine,
          orders.flatMap((order) => order.lines),
        )

        // The receipt of a service or of supplies is the cost itself.
        if (recorded === undefined)
          yield* postExpense({
            ...scope,
            legalEntityId: first.legalEntityId,
            postingDate: receiptDate,
            source,
            number: allocated.number,
            lines: expensed,
            returned: false,
          })

        // Goods enter stock at the purchase price against goods received not invoiced.
        const moved = yield* moveStocked(stocked, (lines) =>
          stock.receiveValued({
            ...scope,
            warehouseId,
            postingDate: receiptDate,
            source,
            supplierPartyId: first.partyId,
            counterRole: "goods_received_not_invoiced",
            lines: lines.map(({ line, requested }) => ({
              itemId: line.productId,
              quantity: requested.quantity,
              unitCost: line.unitPrice,
              ...omitUndefined({ identity: requested.identity }),
            })),
          }),
        )

        if (recorded === undefined) {
          yield* followReceipt({ ...scope, purchaseOrderIds, receiptDate })
        }

        return { id: receiptId, purchaseOrderIds, number: allocated.number, stock: moved }
      }),
      "procurement.receipt.valued",
    )
  }

  const receiveValued = Effect.fn("PurchaseDocumentService.receiveValued")(function* (
    input: Schema.Codec.Encoded<typeof ReceiveValuedInput>,
  ) {
    const { decoded, ...reach } = yield* reachingWarehouses(authorization)(
      ReceiveValuedInput,
      ProcurementCapabilities.purchaseReceiptReceive,
    )(input)

    const { purchaseOrderId, lines, ...receipt } = decoded

    const { purchaseOrderIds: _, ...recorded } = yield* receive(
      { ...receipt, orders: [{ purchaseOrderId, lines }] },
      reach,
    ).pipe(Effect.catchTag("ReceiptOrdersOfOneSupplier", Effect.die))

    return { ...recorded, purchaseOrderId }
  })

  const receiveOrders = Effect.fn("PurchaseDocumentService.receiveOrders")(function* (
    input: Schema.Codec.Encoded<typeof ReceiveOrdersInput>,
  ) {
    const { decoded, ...reach } = yield* reachingWarehouses(authorization)(
      ReceiveOrdersInput,
      ProcurementCapabilities.purchaseReceiptReceive,
    )(input)

    return yield* receive(decoded, reach)
  })

  const returnToSupplier = Effect.fn("PurchaseDocumentService.returnToSupplier")(function* (
    input: Schema.Codec.Encoded<typeof ReturnToSupplierInput>,
  ) {
    const { decoded, ...reach } = yield* reaching(
      ReturnToSupplierInput,
      ProcurementCapabilities.purchaseReturnCreate,
    )(input)

    const scope = { principal: decoded.principal, tenantId: decoded.tenantId }

    return yield* database.withTransaction(
      Effect.gen(function* () {
        yield* requireOrderEntity(database, reach, decoded)

        const returnId = decoded.returnId ?? uuidv7()

        const matching = yield* loadMatching(
          decoded.principal,
          decoded.tenantId,
          decoded.purchaseOrderId,
          true,
        )

        const byLine = new Map(matching.lines.map((line) => [line.purchaseOrderLineId, line]))

        const recorded = (yield* database.query(
          (db) =>
            db
              .select({
                number: purchaseReturns.number,
                purchaseOrderId: purchaseReturns.purchaseOrderId,
                warehouseId: purchaseReturns.warehouseId,
                returnDate: purchaseReturns.returnDate,
              })
              .from(purchaseReturns)
              .where(
                and(
                  eq(purchaseReturns.tenantId, decoded.tenantId),
                  eq(purchaseReturns.id, returnId),
                ),
              ),
          "procurement.return.get",
        ))[0]

        if (recorded !== undefined) {
          yield* requireOrderEntity(database, reach, { ...recorded, tenantId: decoded.tenantId })
          yield* requireSameReturn(decoded, returnId, recorded)
        }

        let number = recorded?.number

        if (number === undefined) {
          for (const requested of decoded.lines) {
            const line = byLine.get(requested.purchaseOrderLineId)

            const available =
              line === undefined ? 0n : BigInt(line.received) - BigInt(line.returned)

            if (BigInt(requested.quantity) > available) {
              return yield* Effect.fail(
                new PurchaseReturnExceedsReceipt({
                  tenantId: decoded.tenantId,
                  purchaseOrderLineId: requested.purchaseOrderLineId,
                  available: available.toString(),
                }),
              )
            }
          }

          const allocated = yield* numbering
            .allocate({
              tenantId: decoded.tenantId,
              scopeId: matching.legalEntityId,
              documentType: "procurement.return",
              documentId: returnId,
              documentDate: decoded.returnDate,
              prefix: "RET/",
            })
            .pipe(Effect.catchTag("SchemaError", (error) => Effect.die(error)))

          number = allocated.number
          yield* database.transaction(async (tx) => {
            await tx.insert(purchaseReturns).values({
              id: returnId,
              tenantId: decoded.tenantId,
              purchaseOrderId: decoded.purchaseOrderId,
              warehouseId: decoded.warehouseId,
              number: allocated.number,
              returnDate: decoded.returnDate,
            })
            await tx.insert(purchaseReturnLines).values(
              decoded.lines.map((line) => ({
                tenantId: decoded.tenantId,
                returnId,
                purchaseOrderId: decoded.purchaseOrderId,
                purchaseOrderLineId: line.purchaseOrderLineId,
                quantity: line.quantity,
              })),
            )
          }, "procurement.return.record")
        }

        const source = { type: "procurement.return", id: returnId }
        const { stocked, expensed } = yield* splitLines(scope, byLine, decoded.lines)

        if (recorded === undefined)
          yield* postExpense({
            ...scope,
            legalEntityId: matching.legalEntityId,
            postingDate: decoded.returnDate,
            source,
            number,
            lines: expensed,
            returned: true,
          })

        // Returned goods leave stock at the purchase price, clearing goods received not invoiced.
        const moved = yield* moveStocked(stocked, (lines) =>
          stock.issueValued({
            ...scope,
            warehouseId: decoded.warehouseId,
            postingDate: decoded.returnDate,
            source,
            counterRole: "goods_received_not_invoiced",
            lines: lines.map(({ line, requested }) => ({
              itemId: line.productId,
              quantity: requested.quantity,
              unitCost: line.unitPrice,
              ...omitUndefined({ identity: requested.identity, condition: requested.condition }),
            })),
          }),
        )

        return { id: returnId, purchaseOrderId: decoded.purchaseOrderId, number, stock: moved }
      }),
      "procurement.return.valued",
    )
  })

  return {
    setSupplierPrice,
    listSupplierPrices,
    listPurchaseReturns,
    draftPurchaseOrder,
    requestPurchaseApproval,
    setPurchaseOrderCurrency,
    releasePurchaseOrder,
    getMatching,
    closePurchaseRest,
    ...(yield* makePipeline),
    ...(yield* makePurchaseDates),
    ...(yield* makeArrivalPunctuality),
    findByNumber,
    findReferences: yield* makeFindReferences,
    printPurchaseOrder: yield* makePrintPurchaseOrder,
    receiveOrders,
    receiveValued,
    returnToSupplier,
  } satisfies PurchaseDocumentService
})

export const PurchaseDocumentsLive = Layer.effect(
  PurchaseDocumentService,
  makePurchaseDocumentService,
)
