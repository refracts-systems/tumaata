import { and, eq, inArray, isNotNull, sql, sum } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import * as Effect from "effect/Effect"

import { invoiceLines, invoices } from "../../../../db/schema/billing.ts"
import {
  type DatabaseService,
  formatSignedMinor,
  hashJson,
  requireExactMajorToMinor,
} from "../../../../framework/foundation/mod.ts"
import type { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { OrderFulfillment, SalesDocumentService } from "../../sales/mod.ts"
import { type DueLine, type InvoicedUnits, selectDue } from "./combined-invoices.ts"
import type { CombinedInvoiceProposal, CombinedInvoiceProposals } from "./contract.ts"
import { RETURN_SOURCE } from "./return-credits.ts"

export type ProposalQuery = {
  readonly principal: Principal
  readonly tenantId: string
  readonly legalEntityId: string
  readonly through: string
  readonly customerId?: string
  readonly excludeDeliveryIds?: ReadonlyArray<string>
}

/** A proposal with one of its orders, whose terms and customer facts all of them share. */
export type Proposal = {
  readonly proposal: CombinedInvoiceProposal
  readonly order: OrderFulfillment
}

type Taken = DueLine & {
  readonly order: OrderFulfillment
  readonly line: OrderFulfillment["lines"][number]
}

/** Orders are joined only when the invoice says the same about them. */
const groupOf = ({ order: { partyId, currency, receivableTerms } }: Taken) =>
  JSON.stringify([partyId, currency, receivableTerms?.termId, receivableTerms?.netDays])

const creditLines = alias(invoiceLines, "credit_lines")

const creditNotes = alias(invoices, "credit_notes")

/** Finds what one invoice for many deliveries would charge now (BIL-MONTH-1). */
export const makeCombinedProposals = (database: DatabaseService, sales: SalesDocumentService) => {
  const invoicedUnits = (tenantId: string, orderLineIds: ReadonlyArray<string>) =>
    orderLineIds.length === 0
      ? Effect.succeed<ReadonlyArray<InvoicedUnits>>([])
      : database.transaction(async (tx) => {
          const credited = tx
            .select({
              lineId: creditLines.sourceLineId,
              units: sum(creditLines.quantity).as("units"),
            })
            .from(creditLines)
            .innerJoin(
              creditNotes,
              and(
                eq(creditNotes.tenantId, creditLines.tenantId),
                eq(creditNotes.id, creditLines.invoiceId),
              ),
            )
            .where(
              and(
                eq(creditLines.tenantId, tenantId),
                eq(creditNotes.kind, "customer_credit_note"),
                eq(creditNotes.sourceType, RETURN_SOURCE),
                isNotNull(creditLines.sourceLineId),
              ),
            )
            .groupBy(creditLines.sourceLineId)
            .as("credited")

          const rows = await tx
            .select({
              orderLineId: invoiceLines.sourceLineId,
              deliveryId: invoiceLines.deliveryId,
              units: sql<string>`sum(${invoiceLines.quantity} - coalesce(${credited.units}, 0))::text`,
            })
            .from(invoiceLines)
            .innerJoin(
              invoices,
              and(
                eq(invoices.tenantId, invoiceLines.tenantId),
                eq(invoices.id, invoiceLines.invoiceId),
              ),
            )
            .leftJoin(credited, eq(credited.lineId, invoiceLines.id))
            .where(
              and(
                eq(invoiceLines.tenantId, tenantId),
                eq(invoices.kind, "customer_invoice"),
                inArray(invoiceLines.sourceLineId, [...orderLineIds]),
              ),
            )
            .groupBy(invoiceLines.sourceLineId, invoiceLines.deliveryId)

          return rows.map((row) => ({
            orderLineId: row.orderLineId!,
            deliveryId: row.deliveryId,
            units: BigInt(row.units),
          }))
        }, "billing.combined_invoice.invoiced")

  const describe = Effect.fnUntraced(function* (group: ReadonlyArray<Taken>) {
    const { order, work } = group[0]!

    const lines = group.map((taken) => ({
      orderId: taken.work.orderId,
      orderNumber: taken.work.orderNumber,
      orderLineId: taken.work.orderLineId,
      deliveryId: taken.work.deliveryId,
      deliveryNumber: taken.work.deliveryNumber,
      productId: taken.line.productId,
      quantity: taken.units.toString(),
      unitPrice: taken.line.unitPrice,
      taxCodeId: taken.line.taxCodeId,
      description: taken.line.description,
    }))

    const subtotal = lines.reduce(
      (total, line) => total + requireExactMajorToMinor(line.unitPrice, 2) * BigInt(line.quantity),
      0n,
    )

    const facts = {
      customerId: work.customerId,
      partyId: order.partyId,
      currency: order.currency!,
      netDays: order.receivableTerms!.netDays,
      subtotal: formatSignedMinor(subtotal, 2),
      lines,
    }

    const fingerprint = yield* hashJson(facts).pipe(
      Effect.catchTags({ DocumentHashFailure: Effect.die, SchemaError: Effect.die }),
    )

    return { proposal: { ...facts, fingerprint }, order } satisfies Proposal
  })

  return Effect.fn("Billing.combinedProposals")(function* (query: ProposalQuery) {
    const { principal, tenantId, legalEntityId, customerId, through } = query

    const work = yield* sales.listDeliveredWork({
      principal,
      tenantId,
      legalEntityId,
      ...(customerId === undefined ? undefined : { customerId }),
    })

    const invoiced = yield* invoicedUnits(tenantId, [
      ...new Set(work.map((line) => line.orderLineId)),
    ])

    const { taken, leftOut } = selectDue(work, invoiced, {
      through,
      excluded: new Set(query.excludeDeliveryIds),
    })

    const orders = new Map(
      yield* Effect.forEach([...new Set(taken.map((line) => line.work.orderId))], (orderId) =>
        sales
          .getFulfillment({ principal, tenantId, orderId })
          .pipe(Effect.map((order) => [orderId, order] as const)),
      ),
    )

    const complete: Taken[] = []
    const incomplete: DueLine[] = []

    for (const due of taken) {
      const order = orders.get(due.work.orderId)
      const line = order?.lines.find(({ orderLineId }) => orderLineId === due.work.orderLineId)

      // An order from before currencies and terms were kept is invoiced by itself.
      if (order?.currency === undefined || order.receivableTerms === undefined) incomplete.push(due)
      else if (line !== undefined) complete.push({ ...due, order, line })
    }

    const proposals = yield* Effect.forEach(Map.groupBy(complete, groupOf).values(), describe)

    const left = [
      ...leftOut,
      ...incomplete.map((line) => ({ ...line, reason: "facts_missing" as const })),
    ]

    return {
      proposals,
      leftOut: left.map(({ work: row, units, reason }) => ({
        customerId: row.customerId,
        orderId: row.orderId,
        orderLineId: row.orderLineId,
        deliveryId: row.deliveryId,
        deliveryNumber: row.deliveryNumber,
        quantity: units.toString(),
        reason,
      })) satisfies CombinedInvoiceProposals["leftOut"],
    }
  })
}
