import { and, asc, eq, inArray, ne, or } from "drizzle-orm"
import * as Effect from "effect/Effect"

import { invoices, supplierReferences } from "../../../../db/schema/billing.ts"
import type { DatabaseService } from "../../../../framework/foundation/mod.ts"
import { SupplierInvoiceAlreadyBilled } from "./errors.ts"

/** Capital letters and spaces make no difference between two spellings of one number (BIL-BILL-4). */
export const referenceKey = (reference: string) => reference.replaceAll(/\s/gu, "").toUpperCase()

/** The number without punctuation and leading zeros: INV-001/26 and INV 1 26 look alike. */
export const looseKey = (reference: string) => {
  const key = referenceKey(reference)

  const bare = key
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .replaceAll(/(^|[^0-9])0+(?=[0-9])/g, "$1")
    .replaceAll(" ", "")

  return bare === "" ? key : bare
}

/** Whether two numbers differ by one character that is another one, is missing, or is too many. */
export const oneCharacterApart = (left: string, right: string) => {
  const [short, long] = left.length <= right.length ? [left, right] : [right, left]
  let start = 0

  while (start < short.length && short[start] === long[start]) start += 1

  return (
    left !== right &&
    long.length - short.length <= 1 &&
    short.slice(start + 1 - (long.length - short.length)) === long.slice(start + 1)
  )
}

type SupplierBill = {
  readonly tenantId: string
  readonly legalEntityId: string
  readonly partyId: string
  readonly invoiceId: string
  readonly supplierReference: string
}

/** Which standing bill holds each number of a supplier (ADR-0259). */
export const makeSupplierReferences = (database: DatabaseService) => ({
  /** Takes the number for a posted bill; the key of the table decides between two at once. */
  take: Effect.fnUntraced(function* (bill: SupplierBill) {
    const { tenantId, legalEntityId, partyId, invoiceId, supplierReference } = bill
    const key = referenceKey(supplierReference)

    const [taken] = yield* database.query(
      (db) =>
        db
          .insert(supplierReferences)
          .values({
            tenantId,
            legalEntityId,
            partyId,
            referenceKey: key,
            looseKey: looseKey(supplierReference),
            invoiceId,
          })
          .onConflictDoNothing()
          .returning(),
      "billing.supplier_reference.take",
    )

    if (taken !== undefined) return

    const [holder] = yield* database.query(
      (db) =>
        db
          .select({ billId: invoices.id, number: invoices.number })
          .from(supplierReferences)
          .innerJoin(
            invoices,
            and(
              eq(invoices.tenantId, supplierReferences.tenantId),
              eq(invoices.id, supplierReferences.invoiceId),
            ),
          )
          .where(
            and(
              eq(supplierReferences.tenantId, tenantId),
              eq(supplierReferences.legalEntityId, legalEntityId),
              eq(supplierReferences.partyId, partyId),
              eq(supplierReferences.referenceKey, key),
            ),
          ),
      "billing.supplier_reference.holder",
    )

    return yield* Effect.fail(
      new SupplierInvoiceAlreadyBilled({
        tenantId,
        partyId,
        supplierReference,
        billId: holder?.billId ?? null,
        number: holder?.number ?? null,
      }),
    )
  }),
  /** An earlier bill of the supplier that this one may repeat (ADR-0259, decision 5). */
  similarTo: Effect.fnUntraced(function* (
    bill: SupplierBill & { readonly invoiceDate: string; readonly total: string },
  ) {
    const loose = looseKey(bill.supplierReference)

    const others = yield* database.query(
      (db) =>
        db
          .select({
            invoiceId: supplierReferences.invoiceId,
            referenceKey: supplierReferences.referenceKey,
            looseKey: supplierReferences.looseKey,
          })
          .from(supplierReferences)
          .innerJoin(
            invoices,
            and(
              eq(invoices.tenantId, supplierReferences.tenantId),
              eq(invoices.id, supplierReferences.invoiceId),
            ),
          )
          .where(
            and(
              eq(supplierReferences.tenantId, bill.tenantId),
              eq(supplierReferences.legalEntityId, bill.legalEntityId),
              eq(supplierReferences.partyId, bill.partyId),
              ne(supplierReferences.invoiceId, bill.invoiceId),
              or(
                eq(supplierReferences.looseKey, loose),
                and(eq(invoices.invoiceDate, bill.invoiceDate), eq(invoices.total, bill.total)),
              ),
            ),
          )
          .orderBy(asc(invoices.createdAt)),
      "billing.supplier_reference.similar",
    )

    const alike = others.find(
      (other) =>
        other.looseKey === loose ||
        oneCharacterApart(other.referenceKey, referenceKey(bill.supplierReference)),
    )

    return alike?.invoiceId ?? null
  }),
  /** Frees the number of a bill that is credited in full, so the right bill can take it. */
  free: (tenantId: string, invoiceId: string) =>
    database.query(
      (db) =>
        db
          .delete(supplierReferences)
          .where(
            and(
              eq(supplierReferences.tenantId, tenantId),
              eq(supplierReferences.invoiceId, invoiceId),
            ),
          ),
      "billing.supplier_reference.free",
    ),
  /** The held numbers among these, for a dry run. */
  held: (tenantId: string, references: ReadonlyArray<string>) =>
    references.length === 0
      ? Effect.succeed([])
      : database.query(
          (db) =>
            db
              .select()
              .from(supplierReferences)
              .where(
                and(
                  eq(supplierReferences.tenantId, tenantId),
                  inArray(supplierReferences.referenceKey, [
                    ...new Set(references.map(referenceKey)),
                  ]),
                ),
              ),
          "billing.supplier_reference.held",
        ),
})
