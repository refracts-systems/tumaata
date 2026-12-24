import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { requireSignedMajorToMinor } from "../../../../framework/foundation/mod.ts"
import { BillingService } from "../../billing/mod.ts"
import { PartyService } from "../../party/mod.ts"
import { SalesDocumentService } from "../../sales/mod.ts"
import { SettlementService } from "../../settlement/mod.ts"
import { type KpiDetail, KpiDetailInput, type KpiDocument, type KpiName } from "./contract.ts"
import type { EntityScope, FigureReads } from "./figures.ts"
import { periodDates, periodsUpTo } from "./period.ts"
import type { Targets } from "./target-store.ts"
import { targetFor } from "./targets.ts"

const trendMonths = 6
const documentLimit = 5

type Days = { readonly from: string; readonly to: string }

/** The trend and the largest documents of one KPI (L1 "Lihat rincian"). */
export const makeKpiDetail = Effect.fn("InsightsService.makeKpiDetail")(function* (
  figures: FigureReads,
  versions: Targets["versions"],
) {
  const billing = yield* BillingService
  const settlement = yield* SettlementService
  const salesDocuments = yield* SalesDocumentService
  const party = yield* PartyService

  const largestInvoices = (scope: EntityScope, days: Days) =>
    billing.largestInvoices({ ...scope, ...days, limit: documentLimit }).pipe(
      Effect.map((invoices) =>
        invoices.map((invoice): KpiDocument => ({
          type: "billing.customer_invoice",
          id: invoice.invoiceId,
          number: invoice.number,
          partyId: invoice.partyId,
          partyName: null,
          date: invoice.invoiceDate,
          daysOverdue: null,
          amount: invoice.subtotal,
        })),
      ),
    )

  const largestOverdue = (scope: EntityScope, side: "receivable" | "payable", asOf: string) =>
    settlement.listOverdue({ ...scope, side, asOf }).pipe(
      Effect.map((documents) =>
        documents
          .map((document) => ({
            document,
            open: requireSignedMajorToMinor(document.openAmount, 2),
          }))
          .toSorted((left, right) =>
            left.open === right.open
              ? left.document.number.localeCompare(right.document.number)
              : left.open < right.open
                ? 1
                : -1,
          )
          .slice(0, documentLimit)
          .map(({ document }): KpiDocument => ({
            type: side === "receivable" ? "billing.customer_invoice" : "billing.supplier_bill",
            id: document.invoiceId,
            number: document.number,
            partyId: document.partyId,
            partyName: null,
            date: document.dueDate,
            daysOverdue: document.daysOverdue,
            amount: document.openAmount,
          })),
      ),
    )

  const largestUndelivered = Effect.fn("InsightsService.largestUndelivered")(function* (
    { legalEntityId, ...scope }: EntityScope,
    asOf: string,
  ) {
    const { byOrder } = yield* salesDocuments.getUndeliveredOrders({
      ...scope,
      legalEntityId,
      asOf,
    })

    const largest = byOrder.slice(0, documentLimit)

    const facts = yield* salesDocuments.findReferences({
      ...scope,
      type: "sales.order",
      ids: largest.map((order) => order.orderId),
    })

    const byId = new Map(facts.map((order) => [order.id, order]))

    return largest.map(({ orderId, value }): KpiDocument => {
      const order = byId.get(orderId)

      return {
        type: "sales.order",
        id: orderId,
        number: order?.number ?? null,
        partyId: order?.partyId ?? null,
        partyName: order?.partyName ?? null,
        date: order?.date ?? null,
        daysOverdue: null,
        amount: value,
      }
    })
  })

  /** Billing and Settlement know the party only by id. */
  const named = Effect.fn("InsightsService.kpiDocuments.names")(function* (
    { principal, tenantId }: EntityScope,
    documents: ReadonlyArray<KpiDocument>,
  ) {
    const partyIds = [
      ...new Set(
        documents.flatMap((document) =>
          document.partyName === null && document.partyId !== null ? [document.partyId] : [],
        ),
      ),
    ]

    if (partyIds.length === 0) return documents

    const { parties } = yield* party
      .findNames({ principal, tenantId, partyIds, relationshipIds: [] })
      .pipe(Effect.catchTag("AuthorizationDenied", () => Effect.succeed({ parties: [] })))

    const names = new Map(parties.map((entry) => [entry.partyId, entry.name]))

    return documents.map((document) => ({
      ...document,
      partyName:
        document.partyName ??
        (document.partyId === null ? null : (names.get(document.partyId) ?? null)),
    }))
  })

  const documentsOf = (scope: EntityScope, kpi: KpiName, days: Days) => {
    switch (kpi) {
      case "netSales":
        return largestInvoices(scope, days)
      case "receivableOverdue":
        return largestOverdue(scope, "receivable", days.to)
      case "payableOverdue":
        return largestOverdue(scope, "payable", days.to)
      case "confirmedUndelivered":
        return largestUndelivered(scope, days.to)
      case "cash":
      case "inventoryValue":
        return null
    }
  }

  return Effect.fn("InsightsService.kpiDetail")(function* (
    input: Schema.Codec.Encoded<typeof KpiDetailInput>,
  ) {
    const { kpi, period, ...scope } = yield* Schema.decodeUnknownEffect(KpiDetailInput)(input)

    const targets = yield* versions(scope, [kpi])

    const trend = yield* Effect.forEach(periodsUpTo(period, trendMonths), (month) => {
      const { from, to } = periodDates(month)

      return figures.amount(scope, kpi, { from, to }).pipe(
        Effect.map((value): string | null => value),
        // No posting rule for the balance: unavailable, not zero.
        Effect.catchTag("PostingRuleNotFound", () => Effect.succeed(null)),
        Effect.map((value) => ({
          period: month,
          value,
          target: targetFor(targets, month)?.amount ?? null,
        })),
      )
    })

    const { from, to } = periodDates(period)
    const documents = documentsOf(scope, kpi, { from, to })

    return {
      legalEntityId: scope.legalEntityId,
      kpi,
      period,
      currency: yield* figures.currency(scope),
      status: trend.at(-1)?.value === null ? "unavailable" : "ok",
      trend,
      targets,
      documents: documents === null ? null : yield* named(scope, yield* documents),
    } satisfies KpiDetail
  })
})
