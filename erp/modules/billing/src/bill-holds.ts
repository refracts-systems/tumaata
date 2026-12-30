import { and, asc, eq, isNull, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import {
  billHolds,
  billLookalikes,
  billTolerances,
  invoiceLines,
  invoices,
  supplierReferences,
} from "../../../../db/schema/billing.ts"
import {
  type DatabaseService,
  formatSignedMinor,
  requireExactMajorToMinor,
} from "../../../../framework/foundation/mod.ts"
import { changeRule, type RuleChangeNote } from "../../../../framework/modules/authorization/mod.ts"
import type { ApprovalServiceContract } from "../../../../framework/modules/approvals/mod.ts"
import type { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { OrderReceiptsReader } from "../../procurement/mod.ts"
import { type BillingDocument, type BillTolerance, BillVarianceSubject } from "./contract.ts"
import { BillPaymentHeld, BillVariancePolicyMissing } from "./errors.ts"
import { type BillMatch, differenceOf, makeArrived, toleranceOf } from "./matching.ts"
import { makeSourceLock } from "./sources.ts"

const minor = (value: string) => requireExactMajorToMinor(value, 2)
const major = (value: bigint) => formatSignedMinor(value, 2)
const ORDER = "procurement.purchase_order"

type Scope = {
  readonly principal: Schema.Schema.Type<typeof Principal>
  readonly tenantId: string
}

/** A starting point until a legal entity sets its own; nobody measured these (ADR-0260). */
const defaultTolerance: BillTolerance = { percent: "2.00", amount: "500000.00" }

const heldBill = {
  invoiceId: billHolds.invoiceId,
  legalEntityId: invoices.legalEntityId,
  number: invoices.number,
  partyId: invoices.partyId,
  invoiceDate: invoices.invoiceDate,
  supplierReference: invoices.supplierReference,
  total: invoices.total,
  openAmount: invoices.openAmount,
  quantityDifference: billHolds.quantityDifference,
  priceDifference: billHolds.priceDifference,
  tolerance: billHolds.tolerance,
  similarInvoiceId: billHolds.similarInvoiceId,
}

type Reasons = Pick<
  typeof billHolds.$inferSelect,
  "quantityDifference" | "priceDifference" | "similarInvoiceId"
> & { readonly total: string }

/** What an approver answers for: the whole bill when it may be a second one, else its difference. */
const atStake = (hold: Reasons) =>
  hold.similarInvoiceId === null
    ? minor(hold.quantityDifference) + minor(hold.priceDifference)
    : minor(hold.total)

type Approval = Effect.Success<ReturnType<ApprovalServiceContract["getForSubject"]>>

const approves = (approval: Approval, hold: Reasons) =>
  approval?.status === "approved" && minor(approval.amount) >= atStake(hold)

/** Keeps a bill from being paid while it differs from its order, or looks like another (BIL-BILL-2). */
export const makeBillHolds = (
  database: DatabaseService,
  approvals: ApprovalServiceContract,
  receipts: Effect.Success<typeof OrderReceiptsReader>,
) => {
  const lockSource = makeSourceLock(database)

  const approvalOf = ({ principal, tenantId }: Scope, invoiceId: string) =>
    approvals.getForSubject({
      principal,
      tenantId,
      subjectType: BillVarianceSubject,
      subjectId: invoiceId,
    })

  const tolerance = Effect.fnUntraced(function* (tenantId: string, legalEntityId: string) {
    const [set] = yield* database.query(
      (db) =>
        db
          .select({ percent: billTolerances.percent, amount: billTolerances.amount })
          .from(billTolerances)
          .where(
            and(
              eq(billTolerances.tenantId, tenantId),
              eq(billTolerances.legalEntityId, legalEntityId),
            ),
          ),
      "billing.bill_tolerance.get",
    )

    return set === undefined
      ? defaultTolerance
      : { percent: major(minor(set.percent)), amount: major(minor(set.amount)) }
  })

  const setTolerance = (
    { principal, tenantId }: Scope,
    legalEntityId: string,
    { percent, amount, reason, reference }: BillTolerance & RuleChangeNote,
  ) => {
    const values = {
      percent,
      amount,
      configuredBy: principal.userAccountId,
      configuredAt: new Date(),
    }

    return changeRule(database, {
      tenantId,
      changedBy: principal.userAccountId,
      rule: "billing.bill_tolerance",
      legalEntityId,
      note: { reason, reference },
      read: tolerance(tenantId, legalEntityId),
      write: database.query(
        (db) =>
          db
            .insert(billTolerances)
            .values({ tenantId, legalEntityId, ...values })
            .onConflictDoUpdate({
              target: [billTolerances.tenantId, billTolerances.legalEntityId],
              set: values,
            }),
        "billing.bill_tolerance.set",
      ),
    })
  }

  /** The bills that did not end their hold themselves; an approval may have ended it. */
  const open = (tenantId: string, ...where: ReadonlyArray<ReturnType<typeof eq>>) =>
    database.query(
      (db) =>
        db
          .select(heldBill)
          .from(billHolds)
          .innerJoin(
            invoices,
            and(eq(invoices.tenantId, billHolds.tenantId), eq(invoices.id, billHolds.invoiceId)),
          )
          .where(and(eq(billHolds.tenantId, tenantId), isNull(billHolds.releasedAt), ...where))
          .orderBy(asc(invoices.invoiceDate), asc(invoices.number))
          .limit(500),
      "billing.bill_hold.open",
    )

  type OpenHold = Effect.Success<ReturnType<typeof open>>[number]

  /** Asks who may decide; null when no step of the policy covers it. */
  const ask = Effect.fnUntraced(function* (scope: Scope, hold: OpenHold, reason: string | null) {
    const subject = {
      principal: scope.principal,
      tenantId: scope.tenantId,
      subjectType: BillVarianceSubject,
      amount: major(atStake(hold)),
    }

    if (!(yield* approvals.isRequired(subject))) return null

    return yield* approvals.submit({
      ...subject,
      subjectId: hold.invoiceId,
      legalEntityId: hold.legalEntityId,
      reason: [hold.supplierReference ?? hold.number, reason].filter(Boolean).join(": "),
    })
  })

  /** Holds a bill that was posted just now, when it differs by more than allowed or looks alike. */
  const place = Effect.fnUntraced(function* (
    scope: Scope,
    bill: BillingDocument,
    match: BillMatch,
    similarInvoiceId: string | null,
  ) {
    const { tenantId, id: invoiceId } = bill
    const allowed = toleranceOf(match.orderValue, yield* tolerance(tenantId, bill.legalEntityId))

    if (similarInvoiceId === null && match.quantity + match.price <= allowed) return

    yield* database.query(
      (db) =>
        db.insert(billHolds).values({
          tenantId,
          invoiceId,
          quantityDifference: major(match.quantity),
          priceDifference: major(match.price),
          tolerance: major(allowed),
          similarInvoiceId,
        }),
      "billing.bill_hold.place",
    )

    const [hold] = yield* open(tenantId, eq(billHolds.invoiceId, invoiceId))
    yield* ask(scope, hold!, null)
  })

  /** Asks again for a bill that is held; no approval when nothing holds it. */
  const askAgain = Effect.fnUntraced(function* (scope: Scope, invoiceId: string, reason: string) {
    const { tenantId } = scope
    const [hold] = yield* open(tenantId, eq(billHolds.invoiceId, invoiceId))

    if (hold === undefined) return { billId: invoiceId, amount: "0.00", approval: null }

    const amount = major(atStake(hold))
    const approval = (yield* approvalOf(scope, invoiceId)) ?? (yield* ask(scope, hold, reason))

    // Without a step nobody could decide the request, and it would wait for good.
    return approval === null
      ? yield* Effect.fail(new BillVariancePolicyMissing({ tenantId, billId: invoiceId, amount }))
      : { billId: invoiceId, amount, approval }
  })

  /** The approval that lets a held bill be paid; none when nothing holds the bill. */
  const requirePayable = Effect.fnUntraced(function* (scope: Scope, invoiceId: string) {
    const [hold] = yield* open(scope.tenantId, eq(billHolds.invoiceId, invoiceId))

    if (hold === undefined) return undefined

    const approval = yield* approvalOf(scope, invoiceId)

    return approval !== null && approves(approval, hold)
      ? approval.id
      : yield* Effect.fail(new BillPaymentHeld({ tenantId: scope.tenantId, invoiceId }))
  })

  /** Asked in the transaction that settles the bill, after which nobody takes the approval back. */
  const pay = Effect.fnUntraced(function* (scope: Scope, invoiceId: string) {
    const { principal, tenantId } = scope
    const requestId = yield* requirePayable(scope, invoiceId)

    if (
      requestId !== undefined &&
      !(yield* approvals.useDecision({ principal, tenantId, requestId }))
    ) {
      return yield* Effect.fail(new BillPaymentHeld({ tenantId, invoiceId }))
    }
  })

  const list = Effect.fnUntraced(function* (scope: Scope, legalEntityId: string) {
    const holds = yield* open(
      scope.tenantId,
      eq(invoices.legalEntityId, legalEntityId),
      sql`${invoices.openAmount} > 0`,
    )

    const asked = yield* Effect.forEach(
      holds,
      (hold) =>
        approvalOf(scope, hold.invoiceId).pipe(Effect.map((approval) => ({ hold, approval }))),
      { concurrency: 4 },
    )

    return asked
      .filter(({ hold, approval }) => !approves(approval, hold))
      .toSorted((left, right) => Number(atStake(right.hold) - atStake(left.hold)))
      .map(({ hold, approval }) => ({
        invoiceId: hold.invoiceId,
        number: hold.number,
        partyId: hold.partyId,
        invoiceDate: hold.invoiceDate,
        supplierReference: hold.supplierReference,
        similarInvoiceId: hold.similarInvoiceId,
        total: major(minor(hold.total)),
        openAmount: major(minor(hold.openAmount)),
        quantityDifference: major(minor(hold.quantityDifference)),
        priceDifference: major(minor(hold.priceDifference)),
        tolerance: major(minor(hold.tolerance)),
        atStake: major(atStake(hold)),
        approval: approval === null ? null : { requestId: approval.id, status: approval.status },
      }))
  })

  /** What every bill of an order still differs by: units go to the bills in the order they came. */
  const differences = Effect.fnUntraced(function* (tenantId: string, purchaseOrderId: string) {
    const orderLines = yield* receipts.read(tenantId, purchaseOrderId)

    const billed = yield* database.query(
      (db) =>
        db
          .select({
            invoiceId: invoices.id,
            orderLineId: invoiceLines.sourceLineId,
            unitPrice: invoiceLines.unitPrice,
            units: sql<string>`(${invoiceLines.quantity} - (
              select coalesce(sum(credit_line.quantity), 0)
              from ${invoiceLines} credit_line
              join ${invoices} credit
                on credit.tenant_id = credit_line.tenant_id and credit.id = credit_line.invoice_id
              where credit_line.tenant_id = ${invoiceLines.tenantId}
                and credit_line.source_line_id = ${invoiceLines.id}
                and credit.kind = 'supplier_credit_note'
            ))::text`,
          })
          .from(invoices)
          .innerJoin(
            invoiceLines,
            and(
              eq(invoiceLines.tenantId, invoices.tenantId),
              eq(invoiceLines.invoiceId, invoices.id),
            ),
          )
          .where(
            and(
              eq(invoices.tenantId, tenantId),
              eq(invoices.kind, "supplier_bill"),
              eq(invoices.sourceType, ORDER),
              eq(invoices.sourceId, purchaseOrderId),
            ),
          )
          .orderBy(asc(invoices.createdAt), asc(invoices.number), asc(invoiceLines.id)),
      "billing.bill_hold.billed",
    )

    const prices = new Map(orderLines.map((line) => [line.purchaseOrderLineId, line.unitPrice]))

    const take = makeArrived(
      new Map(orderLines.map((line) => [line.purchaseOrderLineId, BigInt(line.here)])),
    )

    const byBill = new Map<string, bigint>()

    for (const { invoiceId, orderLineId, unitPrice, units } of billed) {
      const { quantity, price } = differenceOf({
        billed: BigInt(units),
        arrived: take(orderLineId!, BigInt(units)),
        billPrice: unitPrice,
        orderPrice: prices.get(orderLineId!) ?? unitPrice,
      })

      byBill.set(invoiceId, (byBill.get(invoiceId) ?? 0n) + quantity + price)
    }

    return byBill
  })

  /** Ends the holds of an order whose reason is gone, and closes what nobody has to decide now. */
  const review = Effect.fnUntraced(function* (
    scope: Scope,
    purchaseOrderId: string,
    releasedBy: "arrival" | "credit",
  ) {
    const { tenantId } = scope
    yield* lockSource(tenantId, ORDER, purchaseOrderId)

    const holds = yield* open(
      tenantId,
      eq(invoices.sourceType, ORDER),
      eq(invoices.sourceId, purchaseOrderId),
      // A bill that it looked like keeps its number until it is credited in full.
      sql`not exists (
        select from ${billLookalikes}
        join ${supplierReferences}
          on ${supplierReferences.tenantId} = ${billLookalikes.tenantId}
          and ${supplierReferences.invoiceId} = ${billLookalikes.earlierInvoiceId}
        where ${billLookalikes.tenantId} = ${billHolds.tenantId}
          and ${billLookalikes.invoiceId} = ${billHolds.invoiceId}
          and ${billLookalikes.action} = 'hold'
      )`,
    )

    if (holds.length === 0) return

    const left = yield* differences(tenantId, purchaseOrderId)

    for (const hold of holds) {
      const { invoiceId } = hold

      if ((left.get(invoiceId) ?? 0n) > minor(hold.tolerance)) continue

      // An approval ended this one before; closing below keeps it from being taken back for nothing.
      const approved = approves(yield* approvalOf(scope, invoiceId), hold)

      if (!approved)
        yield* database.query(
          (db) =>
            db
              .update(billHolds)
              .set({ releasedAt: new Date(), releasedBy })
              .where(and(eq(billHolds.tenantId, tenantId), eq(billHolds.invoiceId, invoiceId))),
          "billing.bill_hold.release",
        )

      yield* approvals.closeForSubject({
        principal: scope.principal,
        tenantId,
        subjectType: BillVarianceSubject,
        subjectId: invoiceId,
      })
    }
  })

  /** After a credit note on a bill: its own order, and those of the bills that looked like it. */
  const reviewCredited = Effect.fnUntraced(function* (
    scope: Scope,
    bill: Pick<BillingDocument, "id" | "sourceId">,
  ) {
    const alike = yield* database.query(
      (db) =>
        db
          .select({ orderId: invoices.sourceId })
          .from(billHolds)
          .innerJoin(
            billLookalikes,
            and(
              eq(billLookalikes.tenantId, billHolds.tenantId),
              eq(billLookalikes.invoiceId, billHolds.invoiceId),
              eq(billLookalikes.action, "hold"),
            ),
          )
          .innerJoin(
            invoices,
            and(eq(invoices.tenantId, billHolds.tenantId), eq(invoices.id, billHolds.invoiceId)),
          )
          .where(
            and(
              eq(billHolds.tenantId, scope.tenantId),
              eq(billLookalikes.earlierInvoiceId, bill.id),
              isNull(billHolds.releasedAt),
            ),
          ),
      "billing.bill_hold.alike",
    )

    // One order of locking, so two credit notes at once do not wait for each other.
    const orders = new Set([bill.sourceId, ...alike.map(({ orderId }) => orderId)])

    for (const orderId of [...orders].filter((id) => id !== null).toSorted()) {
      yield* review(scope, orderId, "credit")
    }
  })

  return {
    tolerance,
    setTolerance,
    place,
    askAgain,
    requirePayable,
    pay,
    list,
    review,
    reviewCredited,
  }
}
