import { and, asc, eq, inArray, isNotNull, lt, lte, sql } from "drizzle-orm"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import {
  customers,
  deliveries,
  deliveryLines,
  orderLines,
  orderLineTerms,
  orders,
  priceListItems,
  priceLists,
  quotationLines,
  quotations,
} from "../../../../db/schema/sales.ts"
import {
  Database,
  formatSignedMinor,
  isDatabaseConstraint,
  requireExactMajorToMinor,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import { ApprovalService, standsFor } from "../../../../framework/modules/approvals/mod.ts"
import {
  type AuthorizationDenied,
  AuthorizationService,
  reachingCommand,
  reachingWarehouses,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { NumberingService } from "../../../../framework/modules/numbering/mod.ts"
import { PartyService } from "../../party/mod.ts"
import { requireActiveProducts } from "../../product/mod.ts"
import { TaxService } from "../../tax/mod.ts"
import { makePipeline, orderIn } from "./pipeline.ts"
import { SalesCapabilities } from "./capabilities.ts"
import { committedAmount, CreditExposure, standingOf } from "./credit.ts"
import { decidePartyCustomer, PartyCustomerDecision } from "./customer.ts"
import { canonicalEmail, decideQuotationConversion, QuotationConversion } from "./derived-ids.ts"
import {
  AssignCustomerPriceListInput,
  CreatePartyCustomerInput,
  CreatePriceListInput,
  CreditStandingInput,
  type Delivery,
  DraftQuotationInput,
  AcceptQuotationInput,
  ExpireQuotationsInput,
  type NumberCandidate,
  NumberLookupInput,
  CloseOrderRestInput,
  type OrderFulfillment,
  OrderQueryInput,
  type PartyCustomer,
  DeliverySummaryInput,
  type DeliverySummary,
  UndeliveredInput,
  type UndeliveredOrders,
  QuotationApprovalSubject,
  QuotationCommandInput,
  RecordDeliveryInput,
  RecordOrdersDeliveryInput,
  type OrdersDelivery,
  SalesDocumentService,
  type SalesQuotation,
  SetCreditLimitInput,
} from "./documents-contract.ts"
import {
  CustomerAlreadyExists,
  CustomerLegalEntityRequired,
  CustomerNotFound,
  CustomerPartyRoleInvalid,
  DeliveryExceedsOrder,
  DeliveryIdInUse,
  DeliveryOrdersOfOneCustomer,
  OrderLineNotFound,
  PriceListAlreadyExists,
  PriceListNotFound,
  ProductPriceNotFound,
  SalesPriceCurrencyConflict,
  SalesPriceCurrencyRequired,
  QuotationInvalidState,
  QuotationApprovalRequired,
  QuotationLapsed,
  QuotationNotFound,
  SalesOrderInvalidState,
  SalesOrderNotFound,
} from "./errors.ts"
import { anOrderOfDelivery, deliveredOrders } from "./delivery-orders.ts"
import { orderValue, readObligations, settledFor } from "./obligations.ts"
import { makePriceListOperations } from "./price-lists.ts"
import { makeRequestOrderApproval } from "./order-approval.ts"
import { pricesInEffect } from "./price-plan.ts"
import {
  basisPoints,
  decideLinePricing,
  decideQuotationTransition,
  isPastValidity,
  discountedPrice,
  formatPercent,
  highestDiscount,
  lineTotal,
  LinePricing,
  normalizeMoney,
  priceCurrencyConflict,
  QuotationTransition,
  sumLineTotals,
} from "./quotation.ts"
import type * as Schema from "effect/Schema"
import { makeFindReferences } from "./references.ts"
import { makeAdvanceHold, makeAdvanceRequests } from "./advances.ts"
import { makeOrderDates } from "./order-dates.ts"
import { makeDeliveryPunctuality } from "./punctuality.ts"
import { closedUnits, closeRestOf } from "./order-rest.ts"
import { makeCustomerObligations } from "./customer-obligations.ts"
import { makeInvoicingOperations } from "./invoicing.ts"
import { makeReturnOperations } from "./returns.ts"
import type { MayUseEntity } from "./store.ts"

export { discountedPrice }

const nothingDelivered = { delivered: 0n, reopened: 0n, chargeable: 0n }

const customerSelection = {
  id: customers.id,
  tenantId: customers.tenantId,
  name: customers.name,
  email: customers.email,
  partyId: customers.partyId,
  partyRelationshipId: customers.partyRelationshipId,
  legalEntityId: customers.legalEntityId,
  priceListId: customers.priceListId,
}

const toPartyCustomer = (row: {
  id: string
  tenantId: string
  name: string
  email: string
  partyId: string | null
  partyRelationshipId: string | null
  legalEntityId: string | null
  priceListId: string | null
}): PartyCustomer | undefined =>
  row.partyId === null || row.partyRelationshipId === null || row.legalEntityId === null
    ? undefined
    : {
        ...row,
        partyId: row.partyId,
        partyRelationshipId: row.partyRelationshipId,
        legalEntityId: row.legalEntityId,
      }

type AskedDelivery = Schema.Schema.Type<typeof RecordOrdersDeliveryInput>

/** A retry repeats the order, warehouse, and date; anything else under its id is another delivery. */
const requireSameDelivery = (requested: AskedDelivery, recorded: OrdersDelivery) =>
  recorded.orderIds.length === requested.orders.length &&
  requested.orders.every(({ orderId }) => recorded.orderIds.includes(orderId)) &&
  recorded.warehouseId === requested.warehouseId &&
  recorded.deliveryDate === requested.deliveryDate
    ? Effect.void
    : Effect.fail(new DeliveryIdInUse({ tenantId: recorded.tenantId, deliveryId: recorded.id }))

/** What a delivery carries of one order. */
const partOf = (delivery: OrdersDelivery, orderId: string): Delivery => ({
  id: delivery.id,
  tenantId: delivery.tenantId,
  number: delivery.number,
  orderId,
  legalEntityId: delivery.legalEntityId,
  warehouseId: delivery.warehouseId,
  deliveryDate: delivery.deliveryDate,
  lines: delivery.lines
    .filter((line) => line.orderId === orderId)
    .map(({ orderLineId, productId, quantity }) => ({ orderLineId, productId, quantity })),
})

/** A line without a text stores none. */
const textOf = (line: { readonly description?: string }) => line.description ?? null

export const makeSalesDocumentService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const authorized = scopedCommand(authorization)
  const reaching = reachingCommand(authorization)
  const party = yield* PartyService
  const tax = yield* TaxService
  const exposure = yield* CreditExposure
  const requireAdvance = yield* makeAdvanceHold
  const numbering = yield* NumberingService
  const approvals = yield* ApprovalService
  const clock = yield* Clock.Clock
  const priceListOperations = yield* makePriceListOperations
  const requestOrderApproval = yield* makeRequestOrderApproval

  const loadCustomer = (tenantId: string, customerId: string) =>
    Effect.gen(function* () {
      const row = (yield* database.query(
        (db) =>
          db
            .select(customerSelection)
            .from(customers)
            .where(and(eq(customers.tenantId, tenantId), eq(customers.id, customerId))),
        "sales.customer.get",
      ))[0]

      if (row === undefined)
        return yield* Effect.fail(new CustomerNotFound({ tenantId, customerId }))
      const customer = toPartyCustomer(row)

      if (customer === undefined) {
        return yield* Effect.fail(new CustomerLegalEntityRequired({ tenantId, customerId }))
      }

      return customer
    })

  const loadQuotation = (tenantId: string, quotationId: string, lock: boolean) =>
    Effect.gen(function* () {
      const loaded = yield* database.transaction(async (tx) => {
        const query = tx
          .select()
          .from(quotations)
          .where(and(eq(quotations.tenantId, tenantId), eq(quotations.id, quotationId)))

        const header = (await (lock ? query.for("update") : query))[0]

        if (header === undefined) return undefined

        const lines = await tx
          .select()
          .from(quotationLines)
          .where(
            and(eq(quotationLines.tenantId, tenantId), eq(quotationLines.quotationId, quotationId)),
          )
          .orderBy(asc(quotationLines.id))

        return { header, lines }
      }, "sales.quotation.load")

      // Quotations created before priced lines carry no legal entity or validity.
      if (
        loaded === undefined ||
        loaded.header.legalEntityId === null ||
        loaded.header.validUntil === null
      ) {
        return yield* Effect.fail(new QuotationNotFound({ tenantId, quotationId }))
      }

      const { header, lines } = loaded

      const quotation: SalesQuotation = {
        id: header.id,
        tenantId: header.tenantId,
        customerId: header.customerId,
        legalEntityId: header.legalEntityId!,
        status: header.status,
        number: header.number,
        validUntil: header.validUntil!,
        total: normalizeMoney(header.total),
        lines: lines.map((line) => ({
          id: line.id,
          productId: line.productId,
          quantity: line.quantity,
          listPrice: normalizeMoney(line.listPrice),
          discountPercent: formatPercent(basisPoints(line.discountPercent)),
          unitPrice: normalizeMoney(line.unitPrice),
          taxCodeId: line.taxCodeId,
          description: line.description,
          lineTotal: lineTotal(line.unitPrice, line.quantity),
        })),
      }

      return header.currency === null ? quotation : { ...quotation, currency: header.currency }
    })

  const transition = <E = never>(
    decoded: Schema.Schema.Type<typeof QuotationCommandInput>,
    from: SalesQuotation["status"],
    to: "sent" | "accepted" | "rejected",
    mayChange: MayUseEntity,
    guard: (quotation: SalesQuotation) => Effect.Effect<void, E> = () => Effect.void,
  ) =>
    database.withTransaction(
      Effect.gen(function* () {
        const quotation = yield* loadQuotation(decoded.tenantId, decoded.quotationId, true)
        yield* mayChange(quotation.legalEntityId)

        const decision = decideQuotationTransition(quotation.status, from, to)

        if (QuotationTransition.$is("Unchanged")(decision)) return quotation

        if (QuotationTransition.$is("InvalidState")(decision)) {
          return yield* Effect.fail(
            new QuotationInvalidState({
              tenantId: decoded.tenantId,
              quotationId: decoded.quotationId,
              status: decision.status,
            }),
          )
        }

        yield* guard(quotation)

        const now = new Date(clock.currentTimeMillisUnsafe())

        // A quotation is numbered once, when it is sent, in the series of its legal entity
        // (ADR-0095); the transaction that records the status takes the number or returns it.
        const number =
          to === "sent"
            ? (yield* numbering
                .allocate({
                  tenantId: decoded.tenantId,
                  scopeId: quotation.legalEntityId,
                  documentType: "sales.quotation",
                  documentId: quotation.id,
                  documentDate: now.toISOString().slice(0, 10),
                  prefix: "QT/",
                })
                .pipe(Effect.catchTag("SchemaError", (error) => Effect.die(error)))).number
            : quotation.number

        yield* database.query(
          (db) =>
            db
              .update(quotations)
              .set(
                to === "sent"
                  ? { status: to, number, sentAt: now, updatedAt: now }
                  : { status: to, decidedAt: now, updatedAt: now },
              )
              .where(
                and(
                  eq(quotations.tenantId, decoded.tenantId),
                  eq(quotations.id, decoded.quotationId),
                ),
              ),
          "sales.quotation.transition",
        )

        return { ...quotation, status: to, number }
      }),
      "sales.quotation.transition.atomic",
    )

  /**
   * Refuses a quotation whose policy asks for an approval it does not have. Its lines never change
   * after the draft, so this runs before the transition, and the request it makes is kept. Gives the approved
   * request, for the transition to use.
   */
  const requireApproval = Effect.fnUntraced(function* (
    { principal, tenantId, quotationId }: Schema.Schema.Type<typeof QuotationCommandInput>,
    mayChange: MayUseEntity,
  ) {
    const quotation = yield* loadQuotation(tenantId, quotationId, false)
    yield* mayChange(quotation.legalEntityId)

    if (quotation.status !== "draft") return undefined

    const scope = { principal, tenantId }
    const { subjectType } = QuotationApprovalSubject

    const facts = {
      amount: quotation.total,
      measures: { discount_percent: highestDiscount(quotation.lines) },
    }

    if (!(yield* approvals.isRequired({ ...scope, subjectType, ...facts }))) return undefined

    const subject = { subjectType, subjectId: quotationId }

    const drafter = yield* database.query(
      (db) =>
        db
          .select({ createdBy: quotations.createdBy })
          .from(quotations)
          .where(
            and(
              eq(quotations.tenantId, tenantId),
              eq(quotations.id, quotationId),
              isNotNull(quotations.createdBy),
            ),
          ),
      "sales.quotation.drafter",
    )

    const request =
      (yield* approvals.getForSubject({ ...scope, ...subject })) ??
      (yield* approvals.submit({
        ...scope,
        ...subject,
        ...facts,
        contributors: drafter.map(({ createdBy }) => createdBy!),
        legalEntityId: quotation.legalEntityId,
        reason: `Quotation with a discount of up to ${facts.measures.discount_percent}%`,
      }))

    if (request.status === "approved" && standsFor(request, facts)) return request.id

    return yield* Effect.fail(
      new QuotationApprovalRequired({ tenantId, quotationId, status: request.status }),
    )
  })

  const creditStanding = Effect.fn("SalesDocumentService.creditStanding")(function* (
    tenantId: string,
    customerId: string,
    mayRead: MayUseEntity = () => Effect.void,
  ) {
    const rows = yield* database.query(
      (db) =>
        db
          .select({
            creditLimit: customers.creditLimit,
            partyId: customers.partyId,
            legalEntityId: customers.legalEntityId,
          })
          .from(customers)
          .where(and(eq(customers.tenantId, tenantId), eq(customers.id, customerId)))
          .limit(1),
      "sales.customer.credit",
    )

    const customer = rows[0]

    if (customer === undefined) {
      return yield* Effect.fail(new CustomerNotFound({ tenantId, customerId }))
    }

    yield* mayRead(customer.legalEntityId)

    const balance =
      customer.partyId === null || customer.legalEntityId === null
        ? "0.00"
        : yield* exposure.receivableBalance({
            tenantId,
            legalEntityId: customer.legalEntityId,
            partyId: customer.partyId,
          })

    const confirmed = yield* database.query(
      (db) =>
        db
          .select({ id: orders.id, total: orderValue })
          .from(orders)
          .where(
            and(
              eq(orders.tenantId, tenantId),
              eq(orders.customerId, customerId),
              eq(orders.status, "confirmed"),
            ),
          ),
      "sales.customer.credit.confirmed",
    )

    const invoiced = yield* exposure.invoicedNet({
      tenantId,
      orderIds: confirmed.map((order) => order.id),
    })

    return standingOf(
      customerId,
      customer.creditLimit,
      balance,
      committedAmount(
        confirmed.map((order) => order.total),
        invoiced,
      ),
    )
  })

  const getCreditStanding = Effect.fn("SalesDocumentService.getCreditStanding")(function* (
    input: Schema.Codec.Encoded<typeof CreditStandingInput>,
  ) {
    const { decoded, require } = yield* reaching(
      CreditStandingInput,
      SalesCapabilities.customerRead,
    )(input)

    return yield* creditStanding(decoded.tenantId, decoded.customerId, require)
  })

  const setCreditLimit = Effect.fn("SalesDocumentService.setCreditLimit")(function* (
    input: Schema.Codec.Encoded<typeof SetCreditLimitInput>,
  ) {
    const { decoded, require } = yield* reaching(
      SetCreditLimitInput,
      SalesCapabilities.creditLimitConfigure,
    )(input)

    const { tenantId, customerId, creditLimit } = decoded
    const one = and(eq(customers.tenantId, tenantId), eq(customers.id, customerId))

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const [customer] = yield* database.query(
          (db) =>
            db
              .select({ legalEntityId: customers.legalEntityId })
              .from(customers)
              .where(one)
              .for("update"),
          "sales.customer.credit_limit.lookup",
        )

        if (customer === undefined) {
          return yield* Effect.fail(new CustomerNotFound({ tenantId, customerId }))
        }

        yield* require(customer.legalEntityId)

        yield* database.query(
          (db) => db.update(customers).set({ creditLimit, updatedAt: new Date() }).where(one),
          "sales.customer.credit_limit.set",
        )

        return yield* creditStanding(tenantId, customerId)
      }),
      "sales.customer.credit_limit.set.atomic",
    )
  })

  const createPartyCustomer = Effect.fn("SalesDocumentService.createPartyCustomer")(function* (
    input: Schema.Codec.Encoded<typeof CreatePartyCustomerInput>,
  ) {
    const { decoded, require } = yield* reaching(
      CreatePartyCustomerInput,
      SalesCapabilities.customerCreate,
    )(input)

    const relationship = yield* party.getRelationship({
      principal: decoded.principal,
      tenantId: decoded.tenantId,
      relationshipId: decoded.partyRelationshipId,
    })

    yield* require(relationship.legalEntityId)

    const existing = (yield* database.query(
      (db) =>
        db
          .select(customerSelection)
          .from(customers)
          .where(
            and(
              eq(customers.tenantId, decoded.tenantId),
              eq(customers.partyRelationshipId, decoded.partyRelationshipId),
            ),
          ),
      "sales.customer.by_relationship",
    ))[0]

    const decision = decidePartyCustomer(relationship, existing !== undefined)

    if (PartyCustomerDecision.$is("InvalidRole")(decision)) {
      return yield* Effect.fail(
        new CustomerPartyRoleInvalid({
          tenantId: decoded.tenantId,
          partyRelationshipId: decoded.partyRelationshipId,
        }),
      )
    }

    if (PartyCustomerDecision.$is("Existing")(decision)) return toPartyCustomer(existing!)!

    const detail = yield* party.getDetail({
      principal: decoded.principal,
      tenantId: decoded.tenantId,
      partyId: relationship.partyId,
    })

    const email = canonicalEmail(decoded.email)

    const rows = yield* database
      .query(
        (db) =>
          db
            .insert(customers)
            .values({
              tenantId: decoded.tenantId,
              name: detail.party.name,
              email,
              partyId: relationship.partyId,
              partyRelationshipId: relationship.id,
              legalEntityId: relationship.legalEntityId,
            })
            .returning(customerSelection),
        "sales.customer.create_from_party",
      )
      .pipe(
        Effect.mapError((error) =>
          isDatabaseConstraint(error, "customers_tenant_email_key")
            ? new CustomerAlreadyExists({ tenantId: decoded.tenantId, email })
            : error,
        ),
      )

    return toPartyCustomer(rows[0]!)!
  })

  const createPriceList = Effect.fn("SalesDocumentService.createPriceList")(function* (
    input: Schema.Codec.Encoded<typeof CreatePriceListInput>,
  ) {
    const decoded = yield* authorized(
      CreatePriceListInput,
      SalesCapabilities.priceListConfigure,
    )(input)

    const rows = yield* database
      .query(
        (db) =>
          db
            .insert(priceLists)
            .values({ tenantId: decoded.tenantId, name: decoded.name, currency: decoded.currency })
            .returning({
              id: priceLists.id,
              tenantId: priceLists.tenantId,
              name: priceLists.name,
              currency: priceLists.currency,
            }),
        "sales.price_list.create",
      )
      .pipe(
        Effect.mapError((error) =>
          isDatabaseConstraint(error, "price_lists_tenant_name_key")
            ? new PriceListAlreadyExists({ tenantId: decoded.tenantId, name: decoded.name })
            : error,
        ),
      )

    return rows[0]!
  })

  const assignCustomerPriceList = Effect.fn("SalesDocumentService.assignCustomerPriceList")(
    function* (input: Schema.Codec.Encoded<typeof AssignCustomerPriceListInput>) {
      const decoded = yield* authorized(
        AssignCustomerPriceListInput,
        SalesCapabilities.priceListConfigure,
      )(input)

      const { tenantId, priceListId } = decoded

      if (priceListId !== null) {
        const list = yield* database.query(
          (db) =>
            db
              .select({ id: priceLists.id })
              .from(priceLists)
              .where(and(eq(priceLists.tenantId, tenantId), eq(priceLists.id, priceListId))),
          "sales.price_list.get",
        )

        if (list[0] === undefined) {
          return yield* Effect.fail(new PriceListNotFound({ tenantId, priceListId }))
        }
      }

      const customer = yield* loadCustomer(decoded.tenantId, decoded.customerId).pipe(
        Effect.catchTag("CustomerLegalEntityRequired", () =>
          Effect.fail(
            new CustomerNotFound({ tenantId: decoded.tenantId, customerId: decoded.customerId }),
          ),
        ),
      )

      yield* database.query(
        (db) =>
          db
            .update(customers)
            .set({ priceListId: decoded.priceListId, updatedAt: new Date() })
            .where(and(eq(customers.tenantId, decoded.tenantId), eq(customers.id, customer.id))),
        "sales.customer.assign_price_list",
      )

      return { ...customer, priceListId: decoded.priceListId }
    },
  )

  const draftQuotation = Effect.fn("SalesDocumentService.draftQuotation")(function* (
    input: Schema.Codec.Encoded<typeof DraftQuotationInput>,
  ) {
    const { decoded, require } = yield* reaching(
      DraftQuotationInput,
      SalesCapabilities.quotationCreate,
    )(input)

    const customer = yield* loadCustomer(decoded.tenantId, decoded.customerId)
    yield* require(customer.legalEntityId)
    const productIds = [...new Set(decoded.lines.map((line) => line.productId))]

    yield* requireActiveProducts(database, decoded.tenantId, productIds)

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
                    lte(priceListItems.effectiveFrom, decoded.today),
                  ),
                )
                .where(
                  and(
                    eq(priceLists.tenantId, decoded.tenantId),
                    eq(priceLists.id, customer.priceListId!),
                  ),
                ),
            "sales.price_list.prices",
          )

    const listedCurrency = listed[0]?.currency

    const conflict = priceCurrencyConflict(decoded.currency, listedCurrency)

    if (conflict !== undefined) return yield* Effect.fail(new SalesPriceCurrencyConflict(conflict))

    const currency = listedCurrency ?? decoded.currency

    const prices = pricesInEffect(listed, decoded.today)

    const defaults = decoded.lines.some((line) => line.taxCodeId === undefined)
      ? yield* tax.determineTaxCodes({
          principal: decoded.principal,
          tenantId: decoded.tenantId,
          direction: "sales",
          productIds,
        })
      : new Map<string, string | null>()

    const lines = []

    for (const line of decoded.lines) {
      const pricing = decideLinePricing(
        line,
        prices.get(line.productId),
        defaults.get(line.productId),
      )

      if (LinePricing.$is("PriceNotFound")(pricing)) {
        return yield* Effect.fail(
          new ProductPriceNotFound({ tenantId: decoded.tenantId, productId: line.productId }),
        )
      }

      lines.push({
        id: uuidv7(),
        productId: line.productId,
        quantity: line.quantity,
        listPrice: pricing.listPrice,
        discountPercent: pricing.discountPercent,
        unitPrice: pricing.unitPrice,
        taxCodeId: pricing.taxCodeId,
        description: textOf(line),
      })
    }

    if (currency === undefined) return yield* Effect.fail(new SalesPriceCurrencyRequired({}))

    const priced = lines.map((line) => ({
      ...line,
      lineTotal: lineTotal(line.unitPrice, line.quantity),
    }))

    const total = sumLineTotals(priced.map((line) => line.lineTotal))
    const quotationId = uuidv7()
    yield* database.transaction(async (tx) => {
      await tx.insert(quotations).values({
        id: quotationId,
        tenantId: decoded.tenantId,
        customerId: customer.id,
        total,
        legalEntityId: customer.legalEntityId,
        validUntil: decoded.validUntil,
        currency,
        createdBy: decoded.principal.userAccountId,
      })
      await tx.insert(quotationLines).values(
        priced.map((line) => ({
          id: line.id,
          tenantId: decoded.tenantId,
          quotationId,
          productId: line.productId,
          quantity: line.quantity,
          listPrice: line.listPrice,
          discountPercent: line.discountPercent,
          unitPrice: line.unitPrice,
          taxCodeId: line.taxCodeId,
          description: line.description,
        })),
      )
    }, "sales.quotation.draft")

    const quotation = {
      id: quotationId,
      tenantId: decoded.tenantId,
      customerId: customer.id,
      legalEntityId: customer.legalEntityId,
      status: "draft" as const,
      number: null,
      validUntil: decoded.validUntil,
      currency,
      total,
      lines: priced,
    }

    return quotation
  })

  const getQuotation = Effect.fn("SalesDocumentService.getQuotation")(function* (
    input: Schema.Codec.Encoded<typeof QuotationCommandInput>,
  ) {
    const { decoded, require } = yield* reaching(
      QuotationCommandInput,
      SalesCapabilities.quotationRead,
    )(input)

    const quotation = yield* loadQuotation(decoded.tenantId, decoded.quotationId, false)
    yield* require(quotation.legalEntityId)

    return quotation
  })

  const expireQuotations = Effect.fn("SalesDocumentService.expireQuotations")(function* (
    input: Schema.Codec.Encoded<typeof ExpireQuotationsInput>,
  ) {
    const { decoded, within } = yield* reaching(
      ExpireQuotationsInput,
      SalesCapabilities.quotationDecide,
    )(input)

    const now = new Date()

    const rows = yield* database.query(
      (db) =>
        db
          .update(quotations)
          .set({ status: "expired", decidedAt: now, updatedAt: now })
          .where(
            and(
              eq(quotations.tenantId, decoded.tenantId),
              eq(quotations.status, "sent"),
              lt(quotations.validUntil, decoded.asOf),
              within(quotations.legalEntityId),
            ),
          )
          .returning({ id: quotations.id }),
      "sales.quotation.expire",
    )

    return rows.map((row) => row.id).toSorted()
  })

  const convertQuotation = Effect.fn("SalesDocumentService.convertQuotation")(function* (
    input: Schema.Codec.Encoded<typeof QuotationCommandInput>,
  ) {
    const { decoded, require } = yield* reaching(
      QuotationCommandInput,
      SalesCapabilities.orderCreate,
    )(input)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const quotation = yield* loadQuotation(decoded.tenantId, decoded.quotationId, true)
        yield* require(quotation.legalEntityId)

        const existing = yield* database.query(
          (db) =>
            db
              .select({ id: orders.id })
              .from(orders)
              .where(
                and(eq(orders.tenantId, decoded.tenantId), eq(orders.quotationId, quotation.id)),
              ),
          "sales.order.by_quotation",
        )

        const conversion = decideQuotationConversion(existing[0] !== undefined, quotation.status)

        if (QuotationConversion.$is("Existing")(conversion)) return { orderId: existing[0]!.id }

        if (QuotationConversion.$is("InvalidState")(conversion)) {
          return yield* Effect.fail(
            new QuotationInvalidState({
              tenantId: decoded.tenantId,
              quotationId: quotation.id,
              status: conversion.status,
            }),
          )
        }

        const orderId = uuidv7()
        yield* database.transaction(async (tx) => {
          await tx.insert(orders).values({
            id: orderId,
            tenantId: decoded.tenantId,
            customerId: quotation.customerId,
            quotationId: quotation.id,
            priceBasis: "quotation",
            discountPercent: highestDiscount(quotation.lines),
            createdBy: decoded.principal.userAccountId,
            total: quotation.total,
            currency: quotation.currency,
            legalEntityId: quotation.legalEntityId,
          })
          const lines = quotation.lines.map((line) => ({ ...line, orderLineId: uuidv7() }))
          await tx.insert(orderLines).values(
            lines.map((line) => ({
              id: line.orderLineId,
              tenantId: decoded.tenantId,
              orderId,
              itemId: line.productId,
              quantity: line.quantity,
              unitPrice: line.unitPrice,
              description: line.description,
            })),
          )
          await tx.insert(orderLineTerms).values(
            lines.map((line) => ({
              tenantId: decoded.tenantId,
              orderLineId: line.orderLineId,
              listPrice: line.listPrice,
              discountPercent: line.discountPercent,
              taxCodeId: line.taxCodeId,
            })),
          )
        }, "sales.order.from_quotation")

        return { orderId }
      }),
      "sales.quotation.convert",
    )
  })

  const loadFulfillment = (
    tenantId: string,
    orderId: string,
    lock: boolean,
    mayUse: MayUseEntity = () => Effect.void,
  ) =>
    Effect.gen(function* () {
      const loaded = yield* database.transaction(async (tx) => {
        const query = tx
          .select({
            id: orders.id,
            status: orders.status,
            customerId: orders.customerId,
            legalEntityId: orders.legalEntityId,
            currency: orders.currency,
            receivableTermId: orders.receivableTermId,
            receivableTermName: orders.receivableTermName,
            receivableNetDays: orders.receivableNetDays,
          })
          .from(orders)
          .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)))

        const order = (await (lock ? query.for("update") : query))[0]

        if (order === undefined) return undefined

        const customer = (
          await tx
            .select({
              partyId: customers.partyId,
              legalEntityId: customers.legalEntityId,
              customerGroupId: customers.customerGroupId,
            })
            .from(customers)
            .where(and(eq(customers.tenantId, tenantId), eq(customers.id, order.customerId)))
        )[0]

        const lines = await tx
          .select({
            orderLineId: orderLines.id,
            productId: orderLines.itemId,
            quantity: orderLines.quantity,
            unitPrice: orderLines.unitPrice,
            taxCodeId: orderLineTerms.taxCodeId,
            description: orderLines.description,
            closed: sql<string>`${closedUnits}::text`,
          })
          .from(orderLines)
          .leftJoin(
            orderLineTerms,
            and(
              eq(orderLineTerms.tenantId, orderLines.tenantId),
              eq(orderLineTerms.orderLineId, orderLines.id),
            ),
          )
          .where(and(eq(orderLines.tenantId, tenantId), eq(orderLines.orderId, orderId)))
          .orderBy(asc(orderLines.id))

        return {
          order,
          customer,
          lines,
          obligations: await readObligations(tx, tenantId, [orderId]),
        }
      }, "sales.order.fulfillment")

      if (loaded === undefined) {
        return yield* Effect.fail(new SalesOrderNotFound({ tenantId, orderId }))
      }

      yield* mayUse(loaded.order.legalEntityId)

      const { customer } = loaded
      const legalEntityId = loaded.order.legalEntityId ?? customer?.legalEntityId

      if (legalEntityId == null || customer?.partyId == null) {
        return yield* Effect.fail(
          new CustomerLegalEntityRequired({ tenantId, customerId: loaded.order.customerId }),
        )
      }

      const { currency, receivableNetDays, receivableTermId, receivableTermName } = loaded.order

      const fulfillment = {
        orderId: loaded.order.id,
        tenantId,
        legalEntityId,
        customerId: loaded.order.customerId,
        partyId: customer.partyId,
        customerGroupId: customer.customerGroupId,
        status: loaded.order.status,
        lines: loaded.lines.map((line) => {
          const { delivered, reopened, chargeable } =
            loaded.obligations.get(line.orderLineId) ?? nothingDelivered

          return {
            orderLineId: line.orderLineId,
            productId: line.productId,
            quantity: line.quantity,
            unitPrice: normalizeMoney(line.unitPrice),
            taxCodeId: line.taxCodeId ?? null,
            description: line.description,
            delivered: delivered.toString(),
            closed: line.closed,
            reopened: reopened.toString(),
            chargeable: chargeable.toString(),
          }
        }),
      } satisfies OrderFulfillment

      const priced = currency === null ? fulfillment : { ...fulfillment, currency }

      return receivableNetDays === null
        ? priced
        : {
            ...priced,
            receivableTerms: {
              termId: receivableTermId,
              name: receivableTermName,
              netDays: receivableNetDays,
            },
          }
    })

  /**
   * The order asked for, once the caller may read the legal entity stored on it: never the customer's,
   * which a fulfillment falls back to (ADR-0187 decision 7).
   */
  const readableOrder = Effect.fnUntraced(function* (
    input: Schema.Codec.Encoded<typeof OrderQueryInput>,
  ) {
    const { decoded, wholeTenant, require } = yield* reaching(
      OrderQueryInput,
      SalesCapabilities.orderRead,
    )(input)

    if (wholeTenant) return decoded

    const [order] = yield* database.query(
      (db) =>
        db
          .select({ legalEntityId: orders.legalEntityId })
          .from(orders)
          .where(and(eq(orders.tenantId, decoded.tenantId), eq(orders.id, decoded.orderId))),
      "sales.order.legal_entity",
    )

    if (order !== undefined) yield* require(order.legalEntityId)

    return decoded
  })

  const getFulfillment = Effect.fn("SalesDocumentService.getFulfillment")(function* (
    input: Schema.Codec.Encoded<typeof OrderQueryInput>,
  ) {
    const decoded = yield* readableOrder(input)

    return yield* loadFulfillment(decoded.tenantId, decoded.orderId, false)
  })

  const closeOrderRest = Effect.fn("SalesDocumentService.closeOrderRest")(function* (
    input: Schema.Codec.Encoded<typeof CloseOrderRestInput>,
  ) {
    const { decoded, require } = yield* reaching(
      CloseOrderRestInput,
      SalesCapabilities.orderCancel,
    )(input)

    const { tenantId, orderId } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        // Holding the order makes a delivery and the closing of its rest wait for each other.
        yield* closeRestOf(
          database,
          yield* loadFulfillment(tenantId, orderId, true, require),
          decoded,
        )

        return yield* loadFulfillment(tenantId, orderId, false)
      }),
      "sales.order_rest.atomic",
    )
  })

  const loadDelivery = (tenantId: string, deliveryId: string) =>
    database.transaction(async (tx) => {
      const header = (
        await tx
          .select()
          .from(deliveries)
          .where(and(eq(deliveries.tenantId, tenantId), eq(deliveries.id, deliveryId)))
      )[0]

      if (header === undefined) return undefined

      const lines = await tx
        .select({
          orderId: deliveryLines.orderId,
          orderLineId: deliveryLines.orderLineId,
          productId: orderLines.itemId,
          quantity: deliveryLines.quantity,
        })
        .from(deliveryLines)
        .innerJoin(
          orderLines,
          and(
            eq(orderLines.tenantId, deliveryLines.tenantId),
            eq(orderLines.id, deliveryLines.orderLineId),
          ),
        )
        .where(and(eq(deliveryLines.tenantId, tenantId), eq(deliveryLines.deliveryId, deliveryId)))
        .orderBy(asc(deliveryLines.id))

      return {
        id: header.id,
        tenantId: header.tenantId,
        number: header.number,
        orderIds: [...new Set(lines.map((line) => line.orderId))],
        legalEntityId: header.legalEntityId,
        warehouseId: header.warehouseId,
        deliveryDate: header.deliveryDate,
        lines,
      } satisfies OrdersDelivery
    }, "sales.delivery.load")

  const listDeliveries = Effect.fn("SalesDocumentService.listDeliveries")(function* (
    input: Schema.Codec.Encoded<typeof OrderQueryInput>,
  ) {
    const decoded = yield* readableOrder(input)

    yield* loadFulfillment(decoded.tenantId, decoded.orderId, false)

    const headers = yield* database.query((db) => {
      const delivered = deliveredOrders(db)

      return db
        .select({ id: deliveries.id })
        .from(deliveries)
        .innerJoin(
          delivered,
          and(eq(delivered.tenantId, deliveries.tenantId), eq(delivered.deliveryId, deliveries.id)),
        )
        .where(
          and(eq(deliveries.tenantId, decoded.tenantId), eq(delivered.orderId, decoded.orderId)),
        )
        .orderBy(asc(deliveries.deliveryDate), asc(deliveries.number))
    }, "sales.delivery.list")

    const loaded = yield* Effect.forEach(headers, (header) =>
      loadDelivery(decoded.tenantId, header.id),
    )

    return loaded.flatMap((delivery) =>
      delivery === undefined ? [] : [partOf(delivery, decoded.orderId)],
    )
  })

  const findByNumber = Effect.fn("SalesDocumentService.findByNumber")(function* (
    input: Schema.Codec.Encoded<typeof NumberLookupInput>,
  ) {
    const { decoded, within } = yield* reaching(
      NumberLookupInput,
      SalesCapabilities.orderRead,
    )(input)

    const quotation = yield* reaching(NumberLookupInput, SalesCapabilities.quotationRead)(input)
    const { tenantId, number } = decoded

    return yield* database.transaction(async (tx): Promise<ReadonlyArray<NumberCandidate>> => {
      const quoted = await tx
        .select({ id: quotations.id, legalEntityId: quotations.legalEntityId })
        .from(quotations)
        .where(
          and(
            eq(quotations.tenantId, tenantId),
            eq(quotations.number, number),
            quotation.within(quotations.legalEntityId),
          ),
        )
        .limit(20)

      const ordered = await tx
        .select({
          id: orders.id,
          legalEntityId: orders.legalEntityId,
          customerLegalEntityId: customers.legalEntityId,
        })
        .from(orders)
        .innerJoin(
          customers,
          and(eq(customers.tenantId, orders.tenantId), eq(customers.id, orders.customerId)),
        )
        .where(
          and(
            eq(orders.tenantId, tenantId),
            eq(orders.number, number),
            within(orders.legalEntityId),
          ),
        )
        .limit(20)

      const delivered = await tx
        .select({ id: deliveries.id, legalEntityId: deliveries.legalEntityId })
        .from(deliveries)
        .where(
          and(
            eq(deliveries.tenantId, tenantId),
            eq(deliveries.number, number),
            within(deliveries.legalEntityId),
          ),
        )
        .limit(20)

      // A numbered document always has a legal entity: its number was issued in one.
      return [
        ...quoted.map((row) => ({ type: "sales.quotation" as const, ...row })),
        ...ordered.map((row) => ({
          type: "sales.order" as const,
          id: row.id,
          legalEntityId: row.legalEntityId ?? row.customerLegalEntityId,
        })),
        ...delivered.map((row) => ({ type: "sales.delivery" as const, ...row })),
      ].flatMap((row) =>
        row.legalEntityId === null ? [] : [{ ...row, number, legalEntityId: row.legalEntityId }],
      )
    }, "sales.number.lookup")
  })

  const getDeliverySummary = Effect.fn("SalesDocumentService.getDeliverySummary")(function* (
    input: Schema.Codec.Encoded<typeof DeliverySummaryInput>,
  ) {
    const { decoded, require } = yield* reaching(
      DeliverySummaryInput,
      SalesCapabilities.orderRead,
    )(input)

    const [row] = yield* database.query(
      (db) =>
        db
          .select({
            summary: {
              deliveryId: deliveries.id,
              number: deliveries.number,
              deliveryDate: deliveries.deliveryDate,
              customerId: customers.id,
              customerName: customers.name,
            },
            legalEntityId: deliveries.legalEntityId,
          })
          .from(deliveries)
          .innerJoin(orders, and(eq(orders.tenantId, deliveries.tenantId), anOrderOfDelivery))
          .innerJoin(
            customers,
            and(eq(customers.tenantId, orders.tenantId), eq(customers.id, orders.customerId)),
          )
          .where(
            and(eq(deliveries.tenantId, decoded.tenantId), eq(deliveries.id, decoded.deliveryId)),
          ),
      "sales.delivery.summary",
    )

    if (row === undefined) return null

    yield* require(row.legalEntityId)

    return row.summary satisfies DeliverySummary
  })

  const getUndeliveredOrders = Effect.fn("SalesDocumentService.getUndeliveredOrders")(function* (
    input: Schema.Codec.Encoded<typeof UndeliveredInput>,
  ) {
    const { decoded, wholeTenant, require } = yield* reaching(
      UndeliveredInput,
      SalesCapabilities.orderRead,
    )(input)

    const { tenantId, legalEntityId, asOf } = decoded
    yield* require(legalEntityId)

    return yield* database.transaction(async (tx) => {
      // What was delivered by the date: deliveries are dated by their delivery date.
      const deliveredByThen = sql<string>`coalesce((
        select sum(${deliveryLines.quantity}) from ${deliveryLines}
        join ${deliveries} on ${deliveries.tenantId} = ${deliveryLines.tenantId}
          and ${deliveries.id} = ${deliveryLines.deliveryId}
        where ${deliveryLines.tenantId} = ${orderLines.tenantId}
          and ${deliveryLines.orderLineId} = ${orderLines.id}
          and ${deliveries.deliveryDate} <= ${asOf}
      ), 0)`

      const owedByThen = sql<string>`(${orderLines.quantity} + ${settledFor(orderLines, "replace", asOf)})`

      const rows = await tx
        .select({
          orderId: orderLines.orderId,
          unitPrice: orderLines.unitPrice,
          remaining: sql<string>`${owedByThen} - ${deliveredByThen}`,
        })
        .from(orderLines)
        .innerJoin(
          orders,
          and(eq(orders.tenantId, orderLines.tenantId), eq(orders.id, orderLines.orderId)),
        )
        .innerJoin(
          customers,
          and(eq(customers.tenantId, orders.tenantId), eq(customers.id, orders.customerId)),
        )
        .where(
          and(
            eq(orders.tenantId, tenantId),
            eq(orders.status, "confirmed"),
            orderIn(legalEntityId, wholeTenant),
            sql`(${orders.confirmedAt} at time zone 'UTC')::date <= ${asOf}::date`,
            sql`${owedByThen} > ${deliveredByThen}`,
          ),
        )

      const byOrder = new Map<string, bigint>()

      for (const row of rows) {
        const worth = BigInt(row.remaining) * requireExactMajorToMinor(row.unitPrice, 2)
        byOrder.set(row.orderId, (byOrder.get(row.orderId) ?? 0n) + worth)
      }

      const value = [...byOrder.values()].reduce((total, worth) => total + worth, 0n)

      return {
        legalEntityId,
        asOf,
        orders: byOrder.size,
        value: formatSignedMinor(value, 2),
        byOrder: [...byOrder]
          .toSorted(([leftId, left], [rightId, right]) =>
            left === right ? leftId.localeCompare(rightId) : left < right ? 1 : -1,
          )
          .map(([orderId, worth]) => ({ orderId, value: formatSignedMinor(worth, 2) })),
      } satisfies UndeliveredOrders
    }, "sales.orders.undelivered")
  })

  /** Every order, locked in one order of ids, so that two deliveries that share orders wait for each other. */
  const lockOrders = Effect.fnUntraced(function* (
    { tenantId, orders: asked }: AskedDelivery,
    mayUse: MayUseEntity,
  ) {
    const fulfillments = new Map<string, OrderFulfillment>()

    for (const orderId of asked.map((order) => order.orderId).toSorted()) {
      fulfillments.set(orderId, yield* loadFulfillment(tenantId, orderId, true, mayUse))
    }

    return fulfillments
  })

  /** The lines of one order that a delivery may take, or why it may not. */
  const deliverableLines = Effect.fnUntraced(function* (
    tenantId: string,
    { orderId, lines }: AskedDelivery["orders"][number],
    fulfillment: OrderFulfillment,
  ) {
    if (fulfillment.status !== "confirmed") {
      return yield* Effect.fail(
        new SalesOrderInvalidState({ tenantId, orderId, status: fulfillment.status }),
      )
    }

    yield* requireAdvance(tenantId, orderId)

    const byLine = new Map(fulfillment.lines.map((line) => [line.orderLineId, line]))

    const deliverable = []

    for (const { orderLineId, quantity } of lines) {
      const ordered = byLine.get(orderLineId)

      if (ordered === undefined) {
        return yield* Effect.fail(new OrderLineNotFound({ tenantId, orderId, orderLineId }))
      }

      // Units that are replaced are owed again, beside what was never delivered and not let go.
      const owed = BigInt(ordered.quantity) - BigInt(ordered.closed) + BigInt(ordered.reopened)
      const requested = BigInt(ordered.delivered) + BigInt(quantity)

      if (requested > owed) {
        return yield* Effect.fail(
          new DeliveryExceedsOrder({
            tenantId,
            orderLineId,
            ordered: owed.toString(),
            requested: requested.toString(),
          }),
        )
      }

      deliverable.push({ orderId, orderLineId, productId: ordered.productId, quantity })
    }

    return deliverable
  })

  /** Records what leaves together, for one order or several, under one number. */
  const deliver = (
    asked: AskedDelivery,
    require: (
      warehouse: { readonly id: string; readonly legalEntityId: string } | undefined,
    ) => Effect.Effect<void, AuthorizationDenied>,
  ) => {
    const { tenantId, warehouseId, deliveryDate } = asked

    return database.withTransaction(
      Effect.gen(function* () {
        // Locking the orders serializes deliveries, so the cumulative guard holds. An order names the legal
        // entity and the caller the warehouse; one grant has to cover both.
        const fulfillments = yield* lockOrders(asked, (legalEntityId) =>
          require(legalEntityId === null ? undefined : { id: warehouseId, legalEntityId }),
        )

        if (asked.deliveryId !== undefined) {
          const recorded = yield* loadDelivery(tenantId, asked.deliveryId)

          if (recorded !== undefined) {
            // The caller chose the id, so it may name a delivery of another order.
            yield* require({ id: recorded.warehouseId, legalEntityId: recorded.legalEntityId })
            yield* requireSameDelivery(asked, recorded)

            return recorded
          }
        }

        const { customerId, legalEntityId } = fulfillments.get(asked.orders[0]!.orderId)!

        const other = [...fulfillments.values()].find(
          (one) => one.customerId !== customerId || one.legalEntityId !== legalEntityId,
        )

        if (other !== undefined) {
          return yield* Effect.fail(
            new DeliveryOrdersOfOneCustomer({ tenantId, orderId: other.orderId }),
          )
        }

        const lines = (yield* Effect.forEach(asked.orders, (order) =>
          deliverableLines(tenantId, order, fulfillments.get(order.orderId)!),
        )).flat()

        const id = asked.deliveryId ?? uuidv7()

        const { number } = yield* numbering
          .allocate({
            tenantId,
            scopeId: legalEntityId,
            documentType: "sales.delivery",
            documentId: id,
            documentDate: deliveryDate,
            prefix: "DO/",
          })
          .pipe(Effect.catchTag("SchemaError", (error) => Effect.die(error)))

        const header = { id, tenantId, number, legalEntityId, warehouseId, deliveryDate }
        const orderIds = asked.orders.map((order) => order.orderId)

        yield* database.transaction(async (tx) => {
          // One order is named here too; several are named by the lines alone (SAL-DLV-3).
          await tx
            .insert(deliveries)
            .values({ ...header, orderId: orderIds.length === 1 ? orderIds[0]! : null })
          await tx.insert(deliveryLines).values(
            lines.map(({ orderId, orderLineId, quantity }) => ({
              tenantId,
              deliveryId: id,
              orderId,
              orderLineId,
              quantity,
            })),
          )
        }, "sales.delivery.record")

        return { ...header, orderIds, lines } satisfies OrdersDelivery
      }),
      "sales.delivery.atomic",
    )
  }

  const recordDelivery = Effect.fn("SalesDocumentService.recordDelivery")(function* (
    input: Schema.Codec.Encoded<typeof RecordDeliveryInput>,
  ) {
    const { decoded, require } = yield* reachingWarehouses(authorization)(
      RecordDeliveryInput,
      SalesCapabilities.deliveryRecord,
    )(input)

    const { orderId, lines, ...delivery } = decoded

    const recorded = yield* deliver({ ...delivery, orders: [{ orderId, lines }] }, require).pipe(
      Effect.catchTag("DeliveryOrdersOfOneCustomer", Effect.die),
    )

    return partOf(recorded, orderId)
  })

  const recordOrdersDelivery = Effect.fn("SalesDocumentService.recordOrdersDelivery")(function* (
    input: Schema.Codec.Encoded<typeof RecordOrdersDeliveryInput>,
  ) {
    const { decoded, require } = yield* reachingWarehouses(authorization)(
      RecordOrdersDeliveryInput,
      SalesCapabilities.deliveryRecord,
    )(input)

    return yield* deliver(decoded, require)
  })

  return {
    createPartyCustomer,
    getCreditStanding,
    setCreditLimit,
    createPriceList,
    ...priceListOperations,
    ...(yield* makeReturnOperations),
    ...(yield* makeAdvanceRequests),
    ...(yield* makeOrderDates),
    ...(yield* makeDeliveryPunctuality),
    ...(yield* makeInvoicingOperations),
    ...(yield* makeCustomerObligations),
    assignCustomerPriceList,
    draftQuotation,
    getQuotation,
    requestOrderApproval,
    sendQuotation: Effect.fn("SalesDocumentService.sendQuotation")(function* (
      input: Schema.Codec.Encoded<typeof QuotationCommandInput>,
    ) {
      const { decoded, require } = yield* reaching(
        QuotationCommandInput,
        SalesCapabilities.quotationSend,
      )(input)

      const requestId = yield* requireApproval(decoded, require)
      const { principal, tenantId, quotationId } = decoded

      // Its approver may have taken it back since it was read (ADR-0276).
      return yield* transition(decoded, "draft", "sent", require, () =>
        requestId === undefined
          ? Effect.void
          : approvals
              .useDecision({ principal, tenantId, requestId })
              .pipe(
                Effect.flatMap((stands) =>
                  stands
                    ? Effect.void
                    : Effect.fail(
                        new QuotationApprovalRequired({ tenantId, quotationId, status: "pending" }),
                      ),
                ),
              ),
      )
    }),
    acceptQuotation: Effect.fn("SalesDocumentService.acceptQuotation")(function* (
      input: Schema.Codec.Encoded<typeof AcceptQuotationInput>,
    ) {
      const { decoded, require } = yield* reaching(
        AcceptQuotationInput,
        SalesCapabilities.quotationDecide,
      )(input)

      const { tenantId, quotationId, today } = decoded

      return yield* transition(decoded, "sent", "accepted", require, ({ validUntil }) =>
        isPastValidity(validUntil, today)
          ? Effect.fail(new QuotationLapsed({ tenantId, quotationId, validUntil }))
          : Effect.void,
      )
    }),
    rejectQuotation: Effect.fn("SalesDocumentService.rejectQuotation")(function* (
      input: Schema.Codec.Encoded<typeof QuotationCommandInput>,
    ) {
      const { decoded, require } = yield* reaching(
        QuotationCommandInput,
        SalesCapabilities.quotationDecide,
      )(input)

      return yield* transition(decoded, "sent", "rejected", require)
    }),
    expireQuotations,
    convertQuotation,
    getFulfillment,
    closeOrderRest,
    listDeliveries,
    ...(yield* makePipeline),
    getUndeliveredOrders,
    getDeliverySummary,
    findByNumber,
    findReferences: yield* makeFindReferences,
    recordDelivery,
    recordOrdersDelivery,
  } satisfies SalesDocumentService
})

export const SalesDocumentsLive = Layer.effect(SalesDocumentService, makeSalesDocumentService)
