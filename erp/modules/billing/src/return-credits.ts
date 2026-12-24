import { and, asc, desc, eq, inArray, sum } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import * as Effect from "effect/Effect"

import { invoiceLines, invoices } from "../../../../db/schema/billing.ts"
import type { DatabaseService } from "../../../../framework/foundation/mod.ts"

/** The source of a credit note that a customer return caused (ADR-0200). */
export const RETURN_SOURCE = "sales.customer_return"

type ReturnedLine = {
  readonly orderLineId: string
  readonly resolution: "credit" | "replace" | "none"
  readonly settled: string
}

/**
 * The units to credit for a return, per order line: what it settles and has not credited, but only
 * as far as more was invoiced than may be charged. Units that were never invoiced need no credit.
 */
export const returnCreditDue = (facts: {
  readonly lines: ReadonlyArray<ReturnedLine>
  readonly chargeable: ReadonlyMap<string, bigint>
  /** On invoices, before any credit. */
  readonly invoiced: ReadonlyMap<string, bigint>
  /** Credited for any return. */
  readonly credited: ReadonlyMap<string, bigint>
  /** Credited for this return. */
  readonly creditedHere: ReadonlyMap<string, bigint>
}) => {
  const due = new Map<string, bigint>()

  for (const { orderLineId, resolution, settled } of facts.lines) {
    if (resolution !== "credit") continue
    const of = (values: ReadonlyMap<string, bigint>) => values.get(orderLineId) ?? 0n

    const uncredited = BigInt(settled) - of(facts.creditedHere)
    const overcharged = of(facts.invoiced) - of(facts.credited) - of(facts.chargeable)
    const units = uncredited < overcharged ? uncredited : overcharged

    if (units > 0n) due.set(orderLineId, units)
  }

  return due
}

export type OpenInvoiceLine = {
  readonly invoiceId: string
  readonly invoiceLineId: string
  readonly orderLineId: string
  /** Invoiced and not credited by any credit note. */
  readonly quantity: bigint
}

/** Takes the units from the invoice lines in their order, and groups them by invoice. */
export const splitOverInvoices = (
  due: ReadonlyMap<string, bigint>,
  open: ReadonlyArray<OpenInvoiceLine>,
) => {
  const left = new Map(due)
  const byInvoice = new Map<string, Array<{ invoiceLineId: string; quantity: string }>>()

  for (const { invoiceId, invoiceLineId, orderLineId, quantity } of open) {
    const wanted = left.get(orderLineId) ?? 0n
    const taken = wanted < quantity ? wanted : quantity

    if (taken <= 0n) continue
    left.set(orderLineId, wanted - taken)
    byInvoice.set(invoiceId, [
      ...(byInvoice.get(invoiceId) ?? []),
      { invoiceLineId, quantity: taken.toString() },
    ])
  }

  return byInvoice
}

const creditNotes = alias(invoices, "credit_notes")

const creditLines = alias(invoiceLines, "credit_lines")

/** Reads which units of order lines credit notes took off the invoices. */
export const makeReturnCredits = (database: DatabaseService) => ({
  /** Units credited for returns per order line; of one return when it is named. */
  quantities: (tenantId: string, orderLineIds: ReadonlyArray<string>, returnId?: string) =>
    orderLineIds.length === 0
      ? Effect.succeed(new Map<string, bigint>())
      : database
          .query(
            (db) =>
              db
                .select({
                  orderLineId: invoiceLines.sourceLineId,
                  total: sum(creditLines.quantity),
                })
                .from(creditLines)
                .innerJoin(
                  creditNotes,
                  and(
                    eq(creditNotes.tenantId, creditLines.tenantId),
                    eq(creditNotes.id, creditLines.invoiceId),
                  ),
                )
                .innerJoin(
                  invoiceLines,
                  and(
                    eq(invoiceLines.tenantId, creditLines.tenantId),
                    eq(invoiceLines.id, creditLines.sourceLineId),
                  ),
                )
                .where(
                  and(
                    eq(creditLines.tenantId, tenantId),
                    eq(creditNotes.kind, "customer_credit_note"),
                    eq(creditNotes.sourceType, RETURN_SOURCE),
                    returnId === undefined ? undefined : eq(creditNotes.sourceId, returnId),
                    inArray(invoiceLines.sourceLineId, [...orderLineIds]),
                  ),
                )
                .groupBy(invoiceLines.sourceLineId),
            "billing.return_credit.quantities",
          )
          .pipe(
            Effect.map(
              (rows) => new Map(rows.map((row) => [row.orderLineId!, BigInt(row.total ?? "0")])),
            ),
          ),

  /** Invoice lines of these order lines with units no credit note took, the newest invoice first. */
  openLines: (tenantId: string, orderLineIds: ReadonlyArray<string>) =>
    orderLineIds.length === 0
      ? Effect.succeed<ReadonlyArray<OpenInvoiceLine>>([])
      : database.transaction(async (tx) => {
          const billed = await tx
            .select({
              invoiceId: invoices.id,
              invoiceLineId: invoiceLines.id,
              orderLineId: invoiceLines.sourceLineId,
              quantity: invoiceLines.quantity,
            })
            .from(invoiceLines)
            .innerJoin(
              invoices,
              and(
                eq(invoices.tenantId, invoiceLines.tenantId),
                eq(invoices.id, invoiceLines.invoiceId),
              ),
            )
            .where(
              and(
                eq(invoiceLines.tenantId, tenantId),
                eq(invoices.kind, "customer_invoice"),
                inArray(invoiceLines.sourceLineId, [...orderLineIds]),
              ),
            )
            .orderBy(desc(invoices.invoiceDate), desc(invoices.number), asc(invoiceLines.id))

          const credited = await tx
            .select({ lineId: creditLines.sourceLineId, total: sum(creditLines.quantity) })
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
                inArray(
                  creditLines.sourceLineId,
                  billed.map((line) => line.invoiceLineId),
                ),
              ),
            )
            .groupBy(creditLines.sourceLineId)

          const byLine = new Map(credited.map((row) => [row.lineId, BigInt(row.total ?? "0")]))

          return billed.map((line) => ({
            ...line,
            orderLineId: line.orderLineId!,
            quantity: BigInt(line.quantity) - (byLine.get(line.invoiceLineId) ?? 0n),
          }))
        }, "billing.return_credit.open_lines"),

  /** The credit notes of a return, the first one first. */
  notes: (tenantId: string, returnId: string) =>
    database
      .query(
        (db) =>
          db
            .select({ id: invoices.id })
            .from(invoices)
            .where(
              and(
                eq(invoices.tenantId, tenantId),
                eq(invoices.kind, "customer_credit_note"),
                eq(invoices.sourceType, RETURN_SOURCE),
                eq(invoices.sourceId, returnId),
              ),
            )
            .orderBy(asc(invoices.invoiceDate), asc(invoices.number)),
        "billing.return_credit.notes",
      )
      .pipe(Effect.map((rows) => rows.map((row) => row.id))),
})
