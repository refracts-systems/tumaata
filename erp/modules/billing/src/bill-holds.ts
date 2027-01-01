import { and, asc, eq, isNull, or, sql, type SQL } from "drizzle-orm"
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
import {
  type ApprovalServiceContract,
  statedAmount,
} from "../../../../framework/modules/approvals/mod.ts"
import type { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { OrderReceiptsReader } from "../../procurement/mod.ts"
import { chargesOrder, makeOrdersOfBills, ORDER } from "./bill-orders.ts"
import { type BillingDocument, type BillTolerance, BillVarianceSubject } from "./contract.ts"
import { BillPaymentHeld, BillVariancePolicyMissing } from "./errors.ts"
import { type BillMatch, differenceOf, makeArrived, toleranceOf } from "./matching.ts"
import { makeSourceLock } from "./sources.ts"

const minor = (value: string) => requireExactMajorToMinor(value, 2)
const major = (value: bigint) => formatSignedMinor(value, 2)

/** Locked by whoever looks at a held bill, because its orders can arrive at the same time. */
const HELD_BILL = "billing.held_bill"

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
  approval?.status === "approved" && minor(statedAmount(approval).amount) >= atStake(hold)

/** Keeps a bill from being paid while it differs from its order, or looks like another (BIL-BILL-2). */
export const makeBillHolds = (
  database: DatabaseService,
  approvals: ApprovalServiceContract,
  receipts: Effect.Success<typeof OrderReceiptsReader>,
) => {
  const lockSource = makeSourceLock(database)
  const ordersOfBills = makeOrdersOfBills(database)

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
  const open = (tenantId: string, ...where: ReadonlyArray<SQL>) =>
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
      legalEntityId: hold.legalEntityId,
      amount: major(atStake(hold)),
      // A bill is posted in the base currency (BIL-BILL-1).
      currency: null,
    }

    if (!(yield* approvals.isRequired(subject))) return null

    return yield* approvals.submit({
      ...subject,
      subjectId: hold.invoiceId,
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

  /** What each bill still differs by on one order: units go to the bills in the order they came. */
  const differencesOn = Effect.fnUntraced(function* (tenantId: string, purchaseOrderId: string) {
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
          .where(and(eq(invoices.tenantId, tenantId), chargesOrder(purchaseOrderId)))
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

  /** What the bills still differ by, over every order they charge. */
  const differences = Effect.fnUntraced(function* (
    tenantId: string,
    billIds: ReadonlyArray<string>,
  ) {
    const total = new Map<string, bigint>()

    for (const orderId of yield* ordersOfBills(tenantId, billIds)) {
      for (const [invoiceId, amount] of yield* differencesOn(tenantId, orderId)) {
        total.set(invoiceId, (total.get(invoiceId) ?? 0n) + amount)
      }
    }

    return total
  })

  /**
   * Ends the holds of orders whose reason is gone, and closes what nobody has to decide now. The caller names
   * every order that its transaction locks, so two transactions lock them in the same order.
   */
  const review = Effect.fnUntraced(function* (
    scope: Scope,
    purchaseOrderIds: ReadonlyArray<string>,
    releasedBy: "arrival" | "credit",
  ) {
    const { tenantId } = scope

    for (const orderId of [...new Set(purchaseOrderIds)].toSorted()) {
      yield* lockSource(tenantId, ORDER, orderId)
    }

    const heldNow = open(
      tenantId,
      sql`exists (
        select from ${invoiceLines}
        where ${invoiceLines.tenantId} = ${invoices.tenantId}
          and ${invoiceLines.invoiceId} = ${invoices.id}
          and ${or(...purchaseOrderIds.map(chargesOrder))}
      )`,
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

    // A bill may wait for orders that this transaction does not lock. Whoever looks last sees all of them.
    for (const invoiceId of (yield* heldNow).map((hold) => hold.invoiceId).toSorted()) {
      yield* lockSource(tenantId, HELD_BILL, invoiceId)
    }

    const holds = yield* heldNow

    if (holds.length === 0) return

    const left = yield* differences(
      tenantId,
      holds.map((hold) => hold.invoiceId),
    )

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

  /** The orders that a credit note on a bill touches: its own, and those of the bills that looked like it. */
  const ordersOfCredited = Effect.fnUntraced(function* (tenantId: string, billId: string) {
    const alike = yield* database.query(
      (db) =>
        db
          .select({ invoiceId: billHolds.invoiceId })
          .from(billHolds)
          .innerJoin(
            billLookalikes,
            and(
              eq(billLookalikes.tenantId, billHolds.tenantId),
              eq(billLookalikes.invoiceId, billHolds.invoiceId),
              eq(billLookalikes.action, "hold"),
            ),
          )
          .where(
            and(
              eq(billHolds.tenantId, tenantId),
              eq(billLookalikes.earlierInvoiceId, billId),
              isNull(billHolds.releasedAt),
            ),
          ),
      "billing.bill_hold.alike",
    )

    const own = yield* ordersOfBills(tenantId, [billId])

    const others = yield* ordersOfBills(
      tenantId,
      alike.map(({ invoiceId }) => invoiceId),
    )

    // One order of locking, so two credit notes at once do not wait for each other.
    const orders = [...new Set([...own, ...others])].toSorted()

    for (const orderId of orders) yield* lockSource(tenantId, ORDER, orderId)

    return { own, orders }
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
    ordersOfCredited,
  }
}
