import { and, eq } from "drizzle-orm"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  purchaseOrders,
  purchaseOrderUnofficialPrints,
  supplierAccounts,
} from "../../../../db/schema/procurement.ts"
import { Database, DatabaseFailure } from "../../../../framework/foundation/mod.ts"
import { PartyService } from "../../party/mod.ts"
import { ProductService } from "../../product/mod.ts"
import { TaxService } from "../../tax/mod.ts"
import { ProcurementService, type PurchaseOrder } from "./contract.ts"
import { PurchaseOrderDocumentSnapshot, type DocumentParty } from "./document.ts"
import {
  type PrintedPurchaseOrder,
  PurchaseOrderQueryInput,
  type UnrecordedOrderFact,
} from "./documents-contract.ts"
import { estimateOrderTax, type LineTax } from "./order-facts.ts"

type Query = Schema.Schema.Type<typeof PurchaseOrderQueryInput>

/** Leaves out an identifier that belongs to another legal entity than the one that issues the order. */
const shownTo = (legalEntityId: string | null, party: DocumentParty): DocumentParty => ({
  ...party,
  identifiers: party.identifiers.filter(
    (identifier) => identifier.legalEntityId === null || identifier.legalEntityId === legalEntityId,
  ),
})

/** What the order never recorded, so that its print can say so (ADR-0188 decision 14). */
const unrecordedFacts = (
  order: Pick<
    PrintedPurchaseOrder,
    "status" | "number" | "currency" | "issuer" | "taxTotal" | "lines"
  >,
): ReadonlyArray<UnrecordedOrderFact> => {
  const missing: ReadonlyArray<readonly [UnrecordedOrderFact, boolean]> = [
    ["number", order.status !== "draft" && order.number === null],
    ["currency", order.currency === null],
    ["issuer", order.issuer === null],
    ["position", order.lines.some((line) => line.position === null)],
    ["unit", order.lines.some((line) => line.unitOfMeasure === null)],
    ["tax", order.taxTotal === null],
    ["product", order.lines.some((line) => line.productCode === null)],
  ]

  return missing.flatMap(([fact, absent]) => (absent ? [fact] : []))
}

/** What a purchase order prints (ADR-0188 decisions 13 and 14); rendering it is not done here. */
export const makePrintPurchaseOrder = Effect.gen(function* () {
  const database = yield* Database
  const procurement = yield* ProcurementService
  const party = yield* PartyService
  const products = yield* ProductService
  const tax = yield* TaxService

  const loadRecord = Effect.fnUntraced(function* (query: Query) {
    const [record] = yield* database.query(
      (db) =>
        db
          .select({
            status: purchaseOrders.status,
            legalEntityId: purchaseOrders.legalEntityId,
            snapshot: purchaseOrders.issuedSnapshot,
            relationshipId: supplierAccounts.supplierRelationshipId,
          })
          .from(purchaseOrders)
          .innerJoin(
            supplierAccounts,
            and(
              eq(supplierAccounts.tenantId, purchaseOrders.tenantId),
              eq(supplierAccounts.id, purchaseOrders.supplierAccountId),
            ),
          )
          .where(
            and(
              eq(purchaseOrders.tenantId, query.tenantId),
              eq(purchaseOrders.id, query.purchaseOrderId),
            ),
          ),
      "procurement.purchase_order.print",
    )

    return record!
  })

  const fromSnapshot = Effect.fnUntraced(function* (
    status: PurchaseOrder["status"],
    stored: Effect.Success<ReturnType<typeof loadRecord>>["snapshot"],
  ) {
    const { payload, source, capturedAt } = yield* Schema.decodeUnknownEffect(
      PurchaseOrderDocumentSnapshot,
    )(stored).pipe(
      Effect.mapError(
        (cause) => new DatabaseFailure({ operation: "procurement.snapshot.decode", cause }),
      ),
    )

    const { documentType: _documentType, legalEntityId, ...facts } = payload

    return {
      ...facts,
      lines: payload.lines.map((line) => ({ ...line, description: line.description ?? null })),
      source: "snapshot",
      purchaseOrderId: source.id,
      status,
      asOf: capturedAt,
      issuer: shownTo(legalEntityId, payload.issuer),
      supplier: shownTo(legalEntityId, payload.supplier),
      notRecorded: [],
    } satisfies PrintedPurchaseOrder
  })

  const currentParties = Effect.fnUntraced(
    function* (query: Query, record: Effect.Success<ReturnType<typeof loadRecord>>) {
      const scope = { principal: query.principal, tenantId: query.tenantId }

      const relationship = yield* party.getRelationship({
        ...scope,
        relationshipId: record.relationshipId,
      })

      const found = yield* party.lockDocumentParties({
        ...scope,
        legalEntityId: record.legalEntityId ?? relationship.legalEntityId,
        counterpartyId: relationship.partyId,
        includeIdentity: true,
      })

      const { issuer, counterparty, identity, documentLanguage } = found

      return {
        documentLanguage,
        // An order from before it recorded its legal entity prints no issuer.
        issuer:
          record.legalEntityId === null
            ? null
            : shownTo(record.legalEntityId, { name: issuer.name, ...identity!.issuer }),
        supplier: shownTo(record.legalEntityId, {
          name: counterparty.name,
          ...identity!.counterparty,
        }),
      }
    },
    // Foreign keys keep these present.
    Effect.catchTags({
      LegalEntityNotFound: Effect.die,
      PartyNotFound: Effect.die,
      PartyRelationshipNotFound: Effect.die,
    }),
  )

  /** The product of a line, or null for an item an older order took that is not one. */
  const currentProducts = Effect.fnUntraced(function* (query: Query, order: PurchaseOrder) {
    const found = yield* Effect.forEach(
      new Set(order.lines.map((line) => line.itemId)),
      (productId) =>
        products
          .getProduct({ principal: query.principal, tenantId: query.tenantId, productId })
          .pipe(Effect.catchTag("ProductNotFound", () => Effect.succeed(null))),
    )

    return new Map(found.flatMap((product) => (product === null ? [] : [[product.id, product]])))
  })

  /** A draft, or an order from before snapshots were kept, as the records read now. */
  const fromCurrentData = Effect.fnUntraced(function* (
    query: Query,
    order: PurchaseOrder,
    record: Effect.Success<ReturnType<typeof loadRecord>>,
  ) {
    const asOf = new Date(yield* Clock.currentTimeMillis).toISOString()
    const parties = yield* currentParties(query, record)
    const byId = yield* currentProducts(query, order)

    // Only a draft is estimated. A confirmed order states the tax it recorded, or none.
    const estimate =
      order.status === "draft"
        ? yield* estimateOrderTax(
            tax,
            { principal: query.principal, tenantId: query.tenantId },
            asOf.slice(0, 10),
            order.lines,
          )
        : {
            byLine: new Map<string, LineTax>(),
            taxTotal: order.taxTotal,
            grandTotal: order.grandTotal,
          }

    const printed = {
      ...parties,
      source: order.status === "draft" ? ("draft" as const) : ("unofficial" as const),
      purchaseOrderId: order.id,
      status: order.status,
      asOf,
      number: order.number,
      supplierAccountId: order.supplierAccountId,
      confirmedAt: order.confirmedAt,
      currency: order.currency,
      total: order.total,
      taxTotal: estimate.taxTotal,
      grandTotal: estimate.grandTotal,
      lines: order.lines.map(({ itemId, ...line }) => ({
        ...line,
        productId: itemId,
        productCode: byId.get(itemId)?.code ?? null,
        productName: byId.get(itemId)?.name ?? null,
        ...estimate.byLine.get(line.id),
      })),
    }

    return { ...printed, notRecorded: unrecordedFacts(printed) } satisfies PrintedPurchaseOrder
  })

  return Effect.fn("PurchaseDocumentService.printPurchaseOrder")(function* (
    input: Schema.Codec.Encoded<typeof PurchaseOrderQueryInput>,
  ) {
    const query = yield* Schema.decodeUnknownEffect(PurchaseOrderQueryInput)(input)

    // Refuses a reader who may not read the order, or its legal entity.
    const order = yield* procurement
      .getPurchaseOrder(query)
      // A read publishes no event.
      .pipe(Effect.catchTag("EventIdempotencyConflict", (error) => Effect.die(error)))

    const record = yield* loadRecord(query)

    if (record.snapshot !== null) return yield* fromSnapshot(record.status, record.snapshot)

    const printed = yield* fromCurrentData(query, order, record)

    if (printed.source === "unofficial") {
      yield* database.query(
        (db) =>
          db.insert(purchaseOrderUnofficialPrints).values({
            tenantId: query.tenantId,
            purchaseOrderId: query.purchaseOrderId,
            printedBy: query.principal.userAccountId,
            notRecorded: [...printed.notRecorded],
          }),
        "procurement.purchase_order.print.audit",
      )
    }

    return printed
  })
})
