import * as Effect from "effect/Effect"

import { ExchangeRateService } from "../../../erp/modules/accounting/mod.ts"
import { type BillingDocument, BillingService } from "../../../erp/modules/billing/mod.ts"
import {
  PartyContactService,
  PartyService,
  RegisteredPlaceService,
} from "../../../erp/modules/party/mod.ts"
import { ProductService } from "../../../erp/modules/product/mod.ts"
import { SalesDocumentService } from "../../../erp/modules/sales/mod.ts"
import { OrderAdvancesService } from "../../../erp/modules/settlement/mod.ts"
import { TaxService } from "../../../erp/modules/tax/mod.ts"
import type { Principal } from "../../../framework/modules/auth/mod.ts"
import type { TaxInvoiceFacts } from "./tax-invoice-rules.ts"

type Scope = {
  readonly principal: Principal
  readonly tenantId: string
}

/** A period can hold hundreds of invoices, and each is read with several small queries. */
const concurrency = 4

type Place = {
  readonly id: string
  readonly value: string
  readonly validFrom: string
  readonly validUntil: string | null
}

const validOn = (date: string) => (place: Place) =>
  place.validFrom <= date && (place.validUntil === null || place.validUntil >= date)

const distinct = <T>(values: ReadonlyArray<T | null | undefined>) => [
  ...new Set(values.filter((value) => value !== null && value !== undefined)),
]

/** Reads what the rules ask, through the public services; each checks what the caller may read. */
export const makeTaxInvoiceFacts = Effect.gen(function* () {
  const billing = yield* BillingService
  const party = yield* PartyService
  const contacts = yield* PartyContactService
  const places = yield* RegisteredPlaceService
  const products = yield* ProductService
  const taxes = yield* TaxService
  const advances = yield* OrderAdvancesService
  const currencies = yield* ExchangeRateService
  const sales = yield* SalesDocumentService

  /** The NITKU a party has, now or before. */
  const placesOf = (scope: Scope, partyId: string) =>
    places
      .list({ ...scope, partyId })
      .pipe(Effect.map((rows) => rows.filter(({ scheme }) => scheme === "NITKU")))

  const buyerOf = Effect.fnUntraced(function* (scope: Scope, partyId: string) {
    const { detail, book, registered } = yield* Effect.all({
      detail: party.getDetail({ ...scope, partyId }),
      book: contacts.getContactBook({ ...scope, partyId }),
      registered: placesOf(scope, partyId),
    })

    const billingAddress = book.addresses.find(
      ({ purpose, primary }) => purpose === "billing" && primary,
    )

    return {
      name: detail.party.name,
      person: detail.party.kind === "person",
      identifiers: detail.identifiers,
      registered,
      address:
        billingAddress === undefined
          ? ""
          : distinct([
              billingAddress.line1,
              billingAddress.line2,
              billingAddress.city,
              billingAddress.region,
              billingAddress.postalCode,
            ]).join(", "),
    }
  })

  /** The products of the documents, each with whether it is a service and its unit. */
  const productsOf = Effect.fnUntraced(function* (
    scope: Scope,
    documents: ReadonlyArray<BillingDocument>,
  ) {
    const ids = distinct(documents.flatMap(({ lines }) => lines.map(({ productId }) => productId)))

    const rows = yield* Effect.forEach(
      ids,
      (productId) => products.getProduct({ ...scope, productId }),
      { concurrency },
    )

    return new Map(rows.map((product) => [product.id, product]))
  })

  /** The rate each line was charged on the day of the invoice, by the id of the line. */
  const ratesOf = (scope: Scope, { invoiceDate, lines }: BillingDocument) =>
    taxes
      .computeTax({
        ...scope,
        direction: "sales",
        date: invoiceDate,
        lines: lines.map(({ id, netAmount, taxCodeId }) => ({
          key: id,
          base: netAmount,
          taxCodeId,
        })),
      })
      .pipe(Effect.map((computed) => new Map(computed.lines.map((line) => [line.key, line.rate]))))

  const advanceReceived = Effect.fnUntraced(function* (scope: Scope, document: BillingDocument) {
    const orders = distinct([
      document.sourceType === "sales.order" ? document.sourceId : null,
      ...document.lines.map(({ orderId }) => orderId),
    ])

    const received = yield* Effect.forEach(orders, (orderId) =>
      advances.ofSalesOrder({ ...scope, orderId }),
    )

    return received.some(({ payments }) => payments.length > 0)
  })

  /** The days of the deliveries that the lines of a joined invoice name. */
  const deliveredOn = (scope: Scope, { lines }: BillingDocument) =>
    Effect.map(
      Effect.forEach(distinct(lines.map(({ deliveryId }) => deliveryId)), (deliveryId) =>
        sales.getDeliverySummary({ ...scope, deliveryId }),
      ),
      (deliveries) => distinct(deliveries.map((delivery) => delivery?.deliveryDate)),
    )

  /** Our place, when it belongs to the legal entity. */
  const sellerPlace = Effect.fnUntraced(function* (
    scope: Scope,
    legalEntityId: string,
    placeId: string,
  ) {
    const { organizationId } = yield* party.getLegalEntity({ ...scope, legalEntityId })
    const own = yield* placesOf(scope, organizationId)

    return own.find(({ id }) => id === placeId)
  })

  const keepsRupiah = (scope: Scope, legalEntityId: string) =>
    currencies
      .legalEntityCurrencies({ ...scope, legalEntityIds: [legalEntityId] })
      .pipe(Effect.map((byEntity) => byEntity.get(legalEntityId) === "IDR"))

  /** The facts of each document. `chosen` names a place of the buyer where somebody picked one. */
  const gather = Effect.fnUntraced(function* (
    scope: Scope,
    seller: Place | undefined,
    documents: ReadonlyArray<BillingDocument>,
    unitCodes: ReadonlyMap<string, string>,
    chosen: ReadonlyMap<string, string>,
  ) {
    const known = yield* productsOf(scope, documents)

    const buyers = new Map(
      yield* Effect.forEach(
        distinct(documents.map(({ partyId }) => partyId)),
        (partyId) => buyerOf(scope, partyId).pipe(Effect.map((buyer) => [partyId, buyer] as const)),
        { concurrency },
      ),
    )

    return yield* Effect.forEach(
      documents,
      Effect.fnUntraced(function* (document) {
        const { id: invoiceId, invoiceDate, legalEntityId } = document
        const { registered, ...buyer } = buyers.get(document.partyId)!
        const placeId = chosen.get(invoiceId)
        const rates = yield* ratesOf(scope, document)

        const credits = yield* billing.listDocuments({
          ...scope,
          legalEntityId,
          creditedInvoiceId: invoiceId,
        })

        return {
          invoiceId,
          number: document.number,
          date: invoiceDate,
          fromPreviousSystem: document.openedOn !== undefined,
          advanceReceived: yield* advanceReceived(scope, document),
          credited: credits.length > 0,
          deliveredOn: yield* deliveredOn(scope, document),
          sellerPlace: seller !== undefined && validOn(invoiceDate)(seller) ? seller.value : null,
          lines: document.lines.map((line) => {
            const product = line.productId === null ? undefined : known.get(line.productId)

            return {
              name: line.description,
              quantity: line.quantity,
              unitPrice: line.unitPrice,
              netAmount: line.netAmount,
              tax: line.taxAmount,
              rate: line.taxCodeId === null ? null : (rates.get(line.id) ?? null),
              product:
                product === undefined
                  ? null
                  : {
                      service: product.type === "service",
                      unitCode: unitCodes.get(product.unitOfMeasure) ?? null,
                    },
            }
          }),
          buyer: {
            ...buyer,
            places: registered
              .filter((place) => validOn(invoiceDate)(place))
              .flatMap(({ id, value }) => (placeId === undefined || placeId === id ? [value] : [])),
          },
        } satisfies TaxInvoiceFacts & { readonly invoiceId: string }
      }),
      { concurrency },
    )
  })

  return {
    gather,
    sellerPlace,
    keepsRupiah,
    getDocument: billing.getDocument,
    listDocuments: billing.listDocuments,
  }
})
