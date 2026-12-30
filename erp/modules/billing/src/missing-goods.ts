import { and, asc, desc, eq, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import {
  invoiceLines,
  invoices,
  missingGoodsClearingBills,
  missingGoodsClearingLines,
  missingGoodsClearings,
  missingGoodsUndoingBills,
  missingGoodsUndoings,
} from "../../../../db/schema/billing.ts"
import {
  type DatabaseService,
  formatSignedMinor,
  requireExactMajorToMinor,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import {
  type ApprovalServiceContract,
  useApproval,
} from "../../../../framework/modules/approvals/mod.ts"
import type { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import type { GeneralLedgerService } from "../../accounting/mod.ts"
import type { OrderReceiptsReader } from "../../procurement/mod.ts"
import type { UndeliveredTax, UndeliveredTaxReader } from "../../tax/mod.ts"
import {
  type MissingGoods,
  type MissingGoodsClearing,
  type MissingGoodsOutcome,
  MissingGoodsSubject,
} from "./contract.ts"
import {
  BillingDocumentIdInUse,
  BillingDocumentNotFound,
  GoodsNotMissing,
  MissingGoodsApprovalRequired,
  MissingGoodsPolicyMissing,
} from "./errors.ts"
import { makeArrived } from "./matching.ts"
import { inputTaxOutcome, putBack, unitsOfBills } from "./missing-goods-tax.ts"
import { makeSourceLock } from "./sources.ts"

const minor = (value: string) => requireExactMajorToMinor(value, 2)
const major = (value: bigint) => formatSignedMinor(value, 2)
const ORDER = "procurement.purchase_order"
const { subjectType } = MissingGoodsSubject

type Scope = {
  readonly principal: Schema.Schema.Type<typeof Principal>
  readonly tenantId: string
}

type Units = { readonly purchaseOrderLineId: string; readonly quantity: string }

type Asked = {
  readonly clearingId: string
  readonly purchaseOrderId: string
  readonly outcome: MissingGoodsOutcome
  readonly reason: string
  readonly lines: ReadonlyArray<Units>
}

/** Where the value goes that was billed and never came: the supplier owes it, or it is lost. */
const roleOf = (outcome: MissingGoodsOutcome) =>
  outcome === "claim" ? ("supplier_claim" as const) : ("goods_not_received" as const)

/** The credit notes of a bill line, as a sum of one of their columns. */
const creditedOf = (column: "quantity" | "matched_value") => sql<string>`(
  select coalesce(sum(credit_line.${sql.identifier(column)}), 0)
  from ${invoiceLines} credit_line
  join ${invoices} credit
    on credit.tenant_id = credit_line.tenant_id and credit.id = credit_line.invoice_id
  where credit_line.tenant_id = ${invoiceLines.tenantId}
    and credit_line.source_line_id = ${invoiceLines.id}
    and credit.kind = 'supplier_credit_note'
)`

/** Untaxed units have nothing to look at. */
const saidOf = (rules: ReadonlyMap<string, UndeliveredTax>, taxCodeId: string | null) =>
  taxCodeId === null ? "stays" : (rules.get(taxCodeId) ?? "review")

/** One answer for several bills: they agree, or a person looks. */
const together = (said: ReadonlyArray<UndeliveredTax>) => {
  const [first = "stays", ...others] = new Set(said)

  return others.length === 0 ? first : "review"
}

type Left = { readonly purchaseOrderLineId: string; readonly left: string }

/**
 * The units of posted clearings, the newest first, that are no longer missing: what is cleared of an order line
 * above what is still missing of it.
 */
const explainedUnits = <Line extends Left & { readonly clearing: { readonly id: string } }>(
  lines: ReadonlyArray<Line>,
  missing: ReadonlyMap<string, bigint>,
) => {
  const surplus = new Map<string, bigint>()

  for (const { purchaseOrderLineId: id, left } of lines) {
    surplus.set(id, (surplus.get(id) ?? -(missing.get(id) ?? 0n)) + BigInt(left))
  }

  const units = lines.flatMap((line) => {
    const over = surplus.get(line.purchaseOrderLineId) ?? 0n
    const left = BigInt(line.left)
    const quantity = over < left ? over : left

    if (quantity <= 0n) return []

    surplus.set(line.purchaseOrderLineId, over - quantity)

    return [{ line, quantity }]
  })

  return Map.groupBy(units, ({ line }) => line.clearing.id).values()
}

/** Goods that a supplier billed and that are not here, and what was decided about them (BIL-MISSING-1). */
export const makeMissingGoods = (
  database: DatabaseService,
  approvals: ApprovalServiceContract,
  receipts: Effect.Success<typeof OrderReceiptsReader>,
  ledger: GeneralLedgerService,
) => {
  const lockSource = makeSourceLock(database)

  /** What the bills of an order charged and no credit note took back, in the order they came. */
  const billedOn = (tenantId: string, purchaseOrderId: string) =>
    database.query(
      (db) =>
        db
          .select({
            invoiceId: invoices.id,
            number: invoices.number,
            supplierReference: invoices.supplierReference,
            invoiceDate: invoices.invoiceDate,
            openAmount: invoices.openAmount,
            legalEntityId: invoices.legalEntityId,
            partyId: invoices.partyId,
            purchaseOrderLineId: sql<string>`${invoiceLines.sourceLineId}`,
            productId: invoiceLines.productId,
            description: invoiceLines.description,
            invoiceLineId: invoiceLines.id,
            quantity: invoiceLines.quantity,
            taxCodeId: invoiceLines.taxCodeId,
            taxAmount: invoiceLines.taxAmount,
            units: sql<string>`(${invoiceLines.quantity} - ${creditedOf("quantity")})::text`,
            matched: sql<string>`(${invoiceLines.matchedValue} - ${creditedOf("matched_value")})::numeric(24,2)::text`,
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
      "billing.missing_goods.billed",
    )

  const undone = sql<string>`(
    select coalesce(sum(${missingGoodsUndoings.quantity}), 0) from ${missingGoodsUndoings}
    where ${missingGoodsUndoings.tenantId} = ${missingGoodsClearingLines.tenantId}
      and ${missingGoodsUndoings.clearingId} = ${missingGoodsClearingLines.clearingId}
      and ${missingGoodsUndoings.purchaseOrderLineId} = ${missingGoodsClearingLines.purchaseOrderLineId}
  )`

  /** The lines of clearings with what is left of them, the newest first. */
  const linesOf = (tenantId: string, ...where: ReadonlyArray<ReturnType<typeof eq>>) =>
    database.query(
      (db) =>
        db
          .select({
            clearing: missingGoodsClearings,
            purchaseOrderLineId: missingGoodsClearingLines.purchaseOrderLineId,
            quantity: missingGoodsClearingLines.quantity,
            unitPrice: missingGoodsClearingLines.unitPrice,
            left: sql<string>`(${missingGoodsClearingLines.quantity} - ${undone})::text`,
          })
          .from(missingGoodsClearings)
          .innerJoin(
            missingGoodsClearingLines,
            and(
              eq(missingGoodsClearingLines.tenantId, missingGoodsClearings.tenantId),
              eq(missingGoodsClearingLines.clearingId, missingGoodsClearings.id),
            ),
          )
          .where(and(eq(missingGoodsClearings.tenantId, tenantId), ...where))
          .orderBy(
            desc(missingGoodsClearings.createdAt),
            desc(missingGoodsClearings.id),
            asc(missingGoodsClearingLines.purchaseOrderLineId),
          ),
      "billing.missing_goods.clearing_lines",
    )

  const billUndone = sql<string>`(
    select coalesce(sum(${missingGoodsUndoingBills.quantity}), 0) from ${missingGoodsUndoingBills}
    where ${missingGoodsUndoingBills.tenantId} = ${missingGoodsClearingBills.tenantId}
      and ${missingGoodsUndoingBills.clearingId} = ${missingGoodsClearingBills.clearingId}
      and ${missingGoodsUndoingBills.invoiceLineId} = ${missingGoodsClearingBills.invoiceLineId}
  )`

  /** The bills of clearings with what is left of them, the oldest bill first. */
  const billsOf = (tenantId: string, where: ReturnType<typeof eq>) =>
    database.query(
      (db) =>
        db
          .select({
            clearingId: missingGoodsClearings.id,
            outcome: missingGoodsClearings.outcome,
            journalEntryId: missingGoodsClearings.journalEntryId,
            purchaseOrderLineId: missingGoodsClearingBills.purchaseOrderLineId,
            invoiceLineId: missingGoodsClearingBills.invoiceLineId,
            invoiceId: invoices.id,
            number: invoices.number,
            supplierReference: invoices.supplierReference,
            billDate: invoices.invoiceDate,
            quantity: missingGoodsClearingBills.quantity,
            inputTax: missingGoodsClearingBills.inputTax,
            undelivered: missingGoodsClearingBills.undelivered,
            left: sql<string>`(${missingGoodsClearingBills.quantity} - ${billUndone})::text`,
          })
          .from(missingGoodsClearings)
          .innerJoin(
            missingGoodsClearingBills,
            and(
              eq(missingGoodsClearingBills.tenantId, missingGoodsClearings.tenantId),
              eq(missingGoodsClearingBills.clearingId, missingGoodsClearings.id),
            ),
          )
          .innerJoin(
            invoices,
            and(
              eq(invoices.tenantId, missingGoodsClearingBills.tenantId),
              eq(invoices.id, missingGoodsClearingBills.invoiceId),
            ),
          )
          .where(and(eq(missingGoodsClearings.tenantId, tenantId), where))
          .orderBy(
            asc(invoices.createdAt),
            asc(invoices.number),
            asc(missingGoodsClearingBills.invoiceLineId),
          ),
      "billing.missing_goods.clearing_bills",
    )

  type ClearedBills = Effect.Success<ReturnType<typeof billsOf>>

  const lostTaxOf = (bills: ClearedBills) =>
    bills
      .filter(({ undelivered, outcome }) => inputTaxOutcome(undelivered, outcome) === "lost")
      .reduce((sum, bill) => sum + minor(bill.inputTax), 0n)

  type ClearingLine = Effect.Success<ReturnType<typeof linesOf>>[number]

  const isPosted = ({ clearing }: ClearingLine) => clearing.journalEntryId !== null

  /** Every line of an order that is billed and not here, also when that was decided before. */
  const missingOn = Effect.fnUntraced(function* (tenantId: string, purchaseOrderId: string) {
    const bills = yield* billedOn(tenantId, purchaseOrderId)

    if (bills.length === 0) return []

    const orderLines = yield* receipts.read(tenantId, purchaseOrderId)

    const cleared = (yield* linesOf(
      tenantId,
      eq(missingGoodsClearings.purchaseOrderId, purchaseOrderId),
    )).filter(isPosted)

    const decidedUnits = new Map<string, bigint>()

    for (const bill of yield* billsOf(
      tenantId,
      eq(missingGoodsClearings.purchaseOrderId, purchaseOrderId),
    )) {
      if (bill.journalEntryId === null) continue

      decidedUnits.set(
        bill.invoiceLineId,
        (decidedUnits.get(bill.invoiceLineId) ?? 0n) + BigInt(bill.left),
      )
    }

    const take = makeArrived(
      new Map(orderLines.map((line) => [line.purchaseOrderLineId, BigInt(line.here)])),
    )

    return orderLines.flatMap(({ purchaseOrderLineId, unitPrice, here }) => {
      const price = minor(unitPrice)

      const short = bills
        .filter((line) => line.purchaseOrderLineId === purchaseOrderLineId)
        .map((line) => {
          // A bill from before ADR-0260 took only what had come off goods received not invoiced.
          const units = price === 0n ? BigInt(line.units) : minor(line.matched) / price

          return { ...line, units, missing: units - take(purchaseOrderLineId, units) }
        })

      const late = short.filter(({ missing }) => missing > 0n)
      const [first] = late

      if (first === undefined) return []

      const missing = late.reduce((sum, line) => sum + line.missing, 0n)

      const decided = cleared
        .filter((line) => line.purchaseOrderLineId === purchaseOrderLineId)
        .reduce((sum, { left }) => sum + BigInt(left), 0n)

      const open = missing > decided ? missing - decided : 0n

      /** The first open units by bill, with the tax that each bill charged on them. */
      const unitsOf = (units: bigint) =>
        unitsOfBills(late, decidedUnits, units).map(({ bill, quantity }) => ({
          invoiceId: bill.invoiceId,
          invoiceLineId: bill.invoiceLineId,
          taxCodeId: bill.taxCodeId,
          quantity,
          inputTax: (minor(bill.taxAmount) * quantity) / BigInt(bill.quantity),
        }))

      const openUnits = unitsOf(open)

      return [
        {
          legalEntityId: first.legalEntityId,
          partyId: first.partyId,
          missing,
          open,
          unitsOf,
          missingByBill: late,
          taxCodeIds: openUnits.flatMap(({ taxCodeId }) => taxCodeId ?? []),
          view: {
            purchaseOrderId,
            purchaseOrderLineId,
            partyId: first.partyId,
            productId: first.productId,
            description: first.description,
            billed: short.reduce((sum, { units }) => sum + units, 0n).toString(),
            here,
            missing: open.toString(),
            unitPrice,
            value: major(open * price),
            inputTax: major(openUnits.reduce((sum, { inputTax }) => sum + inputTax, 0n)),
            since: first.invoiceDate,
            bills: late.map((line) => ({
              invoiceId: line.invoiceId,
              number: line.number,
              supplierReference: line.supplierReference,
              openAmount: major(minor(line.openAmount)),
            })),
          } satisfies Omit<MissingGoods, "inputTaxOutcomes">,
        },
      ]
    })
  })

  /** What is open in a legal entity, the longest waiting first. */
  const list = Effect.fnUntraced(function* (
    tenantId: string,
    legalEntityId: string,
    readUndelivered: Effect.Success<typeof UndeliveredTaxReader>,
  ) {
    const billed = yield* database.query(
      (db) =>
        db
          .select({
            purchaseOrderLineId: sql<string>`${invoiceLines.sourceLineId}`,
            units: sql<string>`sum(${invoiceLines.quantity} - ${creditedOf("quantity")})::text`,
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
              eq(invoices.legalEntityId, legalEntityId),
              eq(invoices.kind, "supplier_bill"),
              eq(invoices.sourceType, ORDER),
            ),
          )
          .groupBy(invoiceLines.sourceLineId),
      "billing.missing_goods.billed_lines",
    )

    const orders = yield* receipts.shortOf(tenantId, billed)

    const lines = yield* Effect.forEach(orders, (orderId) => missingOn(tenantId, orderId), {
      concurrency: 4,
    })

    const open = lines.flat().filter((line) => line.open > 0n)

    const rules = yield* readUndelivered(tenantId, [
      ...new Set(open.flatMap((line) => line.taxCodeIds)),
    ])

    return open
      .map(({ view, taxCodeIds }): MissingGoods => {
        const said = together(taxCodeIds.map((id) => saidOf(rules, id)))

        return {
          ...view,
          inputTaxOutcomes: {
            claim: inputTaxOutcome(said, "claim"),
            loss: inputTaxOutcome(said, "loss"),
          },
        }
      })
      .toSorted((left, right) => (left.since < right.since ? -1 : left.since > right.since ? 1 : 0))
  })

  const viewOf = Effect.fnUntraced(function* (
    scope: Scope,
    lines: readonly [ClearingLine, ...ReadonlyArray<ClearingLine>],
  ) {
    const [{ clearing }] = lines
    const isOpen = clearing.journalEntryId === null

    const approval = yield* approvals.getForSubject({
      ...scope,
      subjectType,
      subjectId: clearing.id,
    })

    const bills = yield* billsOf(scope.tenantId, eq(missingGoodsClearings.id, clearing.id))

    return {
      id: clearing.id,
      legalEntityId: clearing.legalEntityId,
      purchaseOrderId: clearing.purchaseOrderId,
      partyId: clearing.partyId,
      outcome: clearing.outcome,
      reason: clearing.reason,
      value: major(minor(clearing.value)),
      inputTax: major(minor(clearing.inputTax)),
      lostTax: major(lostTaxOf(bills)),
      requestedBy: clearing.requestedBy,
      postingDate: clearing.postingDate,
      lines: lines.map(({ purchaseOrderLineId, quantity, unitPrice, left }) => ({
        purchaseOrderLineId,
        quantity,
        unitPrice,
        left: isOpen ? "0" : left,
      })),
      bills: bills.map((bill) => ({
        invoiceId: bill.invoiceId,
        number: bill.number,
        supplierReference: bill.supplierReference,
        billDate: bill.billDate,
        purchaseOrderLineId: bill.purchaseOrderLineId,
        quantity: bill.quantity,
        left: isOpen ? "0" : bill.left,
        inputTax: major(minor(bill.inputTax)),
        inputTaxOutcome: inputTaxOutcome(bill.undelivered, bill.outcome),
      })),
      approval: approval === null ? null : { requestId: approval.id, status: approval.status },
    } satisfies MissingGoodsClearing
  })

  /** One clearing with its lines; the caller checks the legal entity. */
  const stored = Effect.fnUntraced(function* (tenantId: string, clearingId: string) {
    const [first, ...rest] = yield* linesOf(tenantId, eq(missingGoodsClearings.id, clearingId))

    return first === undefined ? undefined : ([first, ...rest] as const)
  })

  const load = (tenantId: string, clearingId: string) =>
    stored(tenantId, clearingId).pipe(
      Effect.flatMap((lines) =>
        lines === undefined
          ? Effect.fail(new BillingDocumentNotFound({ tenantId, invoiceId: clearingId }))
          : Effect.succeed(lines),
      ),
    )

  /** The open units of each asked line; more than that is refused. */
  const requireMissing = Effect.fnUntraced(function* (
    tenantId: string,
    purchaseOrderId: string,
    asked: ReadonlyArray<Units>,
  ) {
    const byLine = new Map(
      (yield* missingOn(tenantId, purchaseOrderId)).map((line) => [
        line.view.purchaseOrderLineId,
        line,
      ]),
    )

    return yield* Effect.forEach(asked, ({ purchaseOrderLineId, quantity }) => {
      const line = byLine.get(purchaseOrderLineId)

      return line === undefined || BigInt(quantity) > line.open
        ? Effect.fail(
            new GoodsNotMissing({
              tenantId,
              purchaseOrderLineId,
              missing: (line?.open ?? 0n).toString(),
            }),
          )
        : Effect.succeed({ ...line, quantity: BigInt(quantity) })
    })
  })

  const isSame = (lines: ReadonlyArray<ClearingLine>, asked: Asked) =>
    lines[0]?.clearing.purchaseOrderId === asked.purchaseOrderId &&
    lines[0].clearing.outcome === asked.outcome &&
    lines.length === asked.lines.length &&
    lines.every(({ purchaseOrderLineId, quantity }) =>
      asked.lines.some(
        (line) => line.purchaseOrderLineId === purchaseOrderLineId && line.quantity === quantity,
      ),
    )

  /** Asks somebody else to agree with where the value goes; nothing is posted yet. */
  const request = Effect.fnUntraced(function* (
    scope: Scope,
    asked: Asked,
    readUndelivered: Effect.Success<typeof UndeliveredTaxReader>,
    require: (legalEntityId: string | null) => Effect.Effect<void, AuthorizationDenied>,
  ) {
    const { tenantId } = scope
    const { clearingId, purchaseOrderId, outcome, reason } = asked
    yield* lockSource(tenantId, ORDER, purchaseOrderId)

    const earlier = yield* stored(tenantId, clearingId)

    if (earlier !== undefined) {
      yield* require(earlier[0].clearing.legalEntityId)

      return isSame(earlier, asked)
        ? yield* viewOf(scope, earlier)
        : yield* Effect.fail(new BillingDocumentIdInUse({ tenantId, invoiceId: clearingId }))
    }

    // Before anything about the order is told; one that nobody billed belongs to no legal entity here.
    const [billed] = yield* billedOn(tenantId, purchaseOrderId)
    yield* require(billed?.legalEntityId ?? null)

    const lines = yield* requireMissing(tenantId, purchaseOrderId, asked.lines)
    const { legalEntityId, partyId } = lines[0]!

    const value = lines.reduce((sum, line) => sum + line.quantity * minor(line.view.unitPrice), 0n)

    const units = lines.flatMap((line) =>
      line.unitsOf(line.quantity).map((unit) => ({
        ...unit,
        purchaseOrderLineId: line.view.purchaseOrderLineId,
      })),
    )

    const rules = yield* readUndelivered(tenantId, [
      ...new Set(units.flatMap(({ taxCodeId }) => taxCodeId ?? [])),
    ])

    const bills = units.map(({ taxCodeId, ...unit }) => ({
      ...unit,
      undelivered: saidOf(rules, taxCodeId),
    }))

    const inputTax = bills.reduce((sum, bill) => sum + bill.inputTax, 0n)

    const lostTax = bills
      .filter(({ undelivered }) => inputTaxOutcome(undelivered, outcome) === "lost")
      .reduce((sum, bill) => sum + bill.inputTax, 0n)

    // Whoever approves a loss decides about the tax that is lost with it too.
    const subject = {
      ...scope,
      subjectType,
      amount: major(value + lostTax),
      measures: { outcome },
    }

    // Nobody takes value out of the books alone, so without a step there is no way around.
    if (!(yield* approvals.isRequired(subject))) {
      return yield* Effect.fail(new MissingGoodsPolicyMissing({ tenantId, amount: subject.amount }))
    }

    yield* database.transaction(async (tx) => {
      await tx.insert(missingGoodsClearings).values({
        id: clearingId,
        tenantId,
        legalEntityId,
        purchaseOrderId,
        partyId,
        outcome,
        reason,
        value: major(value),
        inputTax: major(inputTax),
        requestedBy: scope.principal.userAccountId,
      })
      await tx.insert(missingGoodsClearingLines).values(
        lines.map((line) => ({
          tenantId,
          clearingId,
          purchaseOrderLineId: line.view.purchaseOrderLineId,
          quantity: line.quantity.toString(),
          unitPrice: line.view.unitPrice,
        })),
      )
      await tx.insert(missingGoodsClearingBills).values(
        bills.map((bill) => ({
          ...bill,
          tenantId,
          clearingId,
          quantity: bill.quantity.toString(),
          inputTax: major(bill.inputTax),
        })),
      )
    }, "billing.missing_goods.request")

    yield* approvals.submit({ ...subject, subjectId: clearingId, legalEntityId, reason })

    return yield* viewOf(scope, yield* load(tenantId, clearingId))
  })

  /** Takes approved units off goods received not invoiced, when they are still not here. */
  const clear = Effect.fnUntraced(function* (
    scope: Scope,
    clearingId: string,
    postingDate: string,
  ) {
    const { tenantId } = scope
    const [{ clearing: asked }] = yield* load(tenantId, clearingId)
    yield* lockSource(tenantId, ORDER, asked.purchaseOrderId)

    // Read again under the lock: another person may have posted it.
    const lines = yield* load(tenantId, clearingId)

    if (isPosted(lines[0])) return yield* viewOf(scope, lines)

    const approval = yield* approvals.getForSubject({
      ...scope,
      subjectType,
      subjectId: clearingId,
    })

    // Its approver may take it back until this transaction posts the entry (ADR-0276).
    const status = yield* useApproval(approvals, scope, approval)

    if (status !== undefined) {
      return yield* Effect.fail(new MissingGoodsApprovalRequired({ tenantId, clearingId, status }))
    }

    yield* requireMissing(tenantId, asked.purchaseOrderId, lines)

    const lostTax = lostTaxOf(yield* billsOf(tenantId, eq(missingGoodsClearings.id, clearingId)))

    const journal = yield* ledger.postDocumentEntry({
      ...scope,
      legalEntityId: asked.legalEntityId,
      postingDate,
      reference: `billing/missing_goods/${clearingId}`,
      description: asked.reason,
      source: { type: subjectType, id: clearingId },
      lines: [
        {
          role: roleOf(asked.outcome),
          debit: major(minor(asked.value) + lostTax),
          credit: "0",
        },
        { role: "goods_received_not_invoiced", debit: "0", credit: asked.value },
        ...(lostTax === 0n
          ? []
          : [{ role: "input_tax" as const, debit: "0", credit: major(lostTax) }]),
      ],
    })

    yield* database.query(
      (db) =>
        db
          .update(missingGoodsClearings)
          .set({
            postingDate,
            journalEntryId: journal.id,
            postedBy: scope.principal.userAccountId,
          })
          .where(
            and(
              eq(missingGoodsClearings.tenantId, tenantId),
              eq(missingGoodsClearings.id, clearingId),
            ),
          ),
      "billing.missing_goods.post",
    )

    return yield* viewOf(scope, yield* load(tenantId, clearingId))
  })

  /** Puts units of a posted clearing back on goods received not invoiced. */
  const undo = Effect.fnUntraced(function* (
    scope: Scope,
    { clearing }: ClearingLine,
    units: ReadonlyArray<{ readonly line: ClearingLine; readonly quantity: bigint }>,
    {
      cause,
      reason = null,
      postingDate,
      missing = new Map(),
    }: {
      readonly cause: "arrival" | "credit" | "person"
      readonly reason?: string | null
      readonly postingDate: string
      /** What is still missing of each bill line, so that the tax goes back to the bill that was explained. */
      readonly missing?: ReadonlyMap<string, bigint>
    },
  ) {
    const { tenantId } = scope
    const undoingId = uuidv7()

    const value = units.reduce(
      (sum, { line, quantity }) => sum + quantity * minor(line.unitPrice),
      0n,
    )

    const cleared = yield* billsOf(tenantId, eq(missingGoodsClearings.id, clearing.id))

    const back = units.flatMap(({ line, quantity }) =>
      putBack(
        cleared.filter((bill) => bill.purchaseOrderLineId === line.purchaseOrderLineId),
        missing,
        quantity,
      ),
    )

    const foundTax = back
      .filter(({ bill }) => inputTaxOutcome(bill.undelivered, bill.outcome) === "lost")
      .reduce((sum, { inputTax }) => sum + inputTax, 0n)

    const journal = yield* ledger.postDocumentEntry({
      ...scope,
      legalEntityId: clearing.legalEntityId,
      postingDate,
      reference: `billing/missing_goods/${clearing.id}/${undoingId}`,
      source: { type: subjectType, id: clearing.id },
      lines: [
        { role: "goods_received_not_invoiced", debit: major(value), credit: "0" },
        ...(foundTax === 0n
          ? []
          : [{ role: "input_tax" as const, debit: major(foundTax), credit: "0" }]),
        { role: roleOf(clearing.outcome), debit: "0", credit: major(value + foundTax) },
      ],
    })

    yield* database.query(
      (db) =>
        db.insert(missingGoodsUndoings).values(
          units.map(({ line, quantity }) => ({
            tenantId,
            undoingId,
            clearingId: clearing.id,
            purchaseOrderLineId: line.purchaseOrderLineId,
            quantity: quantity.toString(),
            cause,
            reason,
            postingDate,
            undoneBy: scope.principal.userAccountId,
            journalEntryId: journal.id,
          })),
        ),
      "billing.missing_goods.undo",
    )

    if (back.length === 0) return

    yield* database.query(
      (db) =>
        db.insert(missingGoodsUndoingBills).values(
          back.map(({ bill, quantity, inputTax }) => ({
            tenantId,
            undoingId,
            clearingId: clearing.id,
            invoiceLineId: bill.invoiceLineId,
            quantity: quantity.toString(),
            inputTax: major(inputTax),
          })),
        ),
      "billing.missing_goods.undo_bills",
    )
  })

  /** A person takes back what is left of a clearing, such as a claim that the supplier refuses. */
  const takeBack = Effect.fnUntraced(function* (
    scope: Scope,
    clearingId: string,
    { reason, postingDate }: { readonly reason: string; readonly postingDate: string },
  ) {
    const { tenantId } = scope
    const [{ clearing }] = yield* load(tenantId, clearingId)
    yield* lockSource(tenantId, ORDER, clearing.purchaseOrderId)

    const lines = yield* load(tenantId, clearingId)

    const units = lines
      .filter((line) => isPosted(line) && line.left !== "0")
      .map((line) => ({ line, quantity: BigInt(line.left) }))

    if (units.length > 0) {
      yield* undo(scope, lines[0], units, { cause: "person", reason, postingDate })
    }

    return yield* viewOf(scope, yield* load(tenantId, clearingId))
  })

  /**
   * After a receipt or a credit note: units that are no longer missing leave the newest clearing first, so the
   * document that explains them now finds goods received not invoiced as if nothing had been decided.
   */
  const review = Effect.fnUntraced(function* (
    scope: Scope,
    purchaseOrderId: string,
    cause: "arrival" | "credit",
    postingDate: string,
  ) {
    const { tenantId } = scope
    yield* lockSource(tenantId, ORDER, purchaseOrderId)

    const lines = yield* linesOf(
      tenantId,
      eq(missingGoodsClearings.purchaseOrderId, purchaseOrderId),
    )

    if (lines.length === 0) return

    const missing = yield* missingOn(tenantId, purchaseOrderId)
    const byLine = new Map(missing.map((line) => [line.view.purchaseOrderLineId, line]))

    const explained = explainedUnits(
      lines.filter(isPosted),
      new Map(missing.map((line) => [line.view.purchaseOrderLineId, line.missing])),
    )

    const missingByBill = new Map(
      missing.flatMap((line) =>
        line.missingByBill.map((bill) => [bill.invoiceLineId, bill.missing]),
      ),
    )

    for (const units of explained) {
      yield* undo(scope, units[0]!.line, units, { cause, postingDate, missing: missingByBill })
    }

    // A request that asks for more than is missing now is closed, so nobody decides it for nothing.
    const pointless = new Set(
      lines
        .filter(
          (line) =>
            !isPosted(line) &&
            BigInt(line.quantity) > (byLine.get(line.purchaseOrderLineId)?.open ?? 0n),
        )
        .map(({ clearing }) => clearing.id),
    )

    for (const subjectId of pointless) {
      yield* approvals.closeForSubject({ ...scope, subjectType, subjectId })
    }
  })

  /** What was asked and decided in a legal entity, the newest first. */
  const clearings = Effect.fnUntraced(function* (scope: Scope, legalEntityId: string) {
    const { tenantId } = scope

    const newest = yield* database.query(
      (db) =>
        db
          .select({ id: missingGoodsClearings.id })
          .from(missingGoodsClearings)
          .where(
            and(
              eq(missingGoodsClearings.tenantId, tenantId),
              eq(missingGoodsClearings.legalEntityId, legalEntityId),
            ),
          )
          .orderBy(desc(missingGoodsClearings.createdAt), desc(missingGoodsClearings.id))
          .limit(200),
      "billing.missing_goods.clearings",
    )

    return yield* Effect.forEach(
      newest,
      ({ id }) =>
        load(tenantId, id).pipe(
          // It was listed just now, and a clearing is never deleted.
          Effect.catchTag("BillingDocumentNotFound", Effect.die),
          Effect.flatMap((lines) => viewOf(scope, lines)),
        ),
      { concurrency: 4 },
    )
  })

  return { list, clearings, load, viewOf, request, clear, takeBack, review }
}
