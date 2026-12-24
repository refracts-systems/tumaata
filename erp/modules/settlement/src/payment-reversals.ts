import { and, eq, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { paymentAllocations, paymentReversals, payments } from "../../../../db/schema/settlement.ts"
import {
  type DatabaseFailure,
  type DatabaseService,
  requireExactMajorToMinor,
} from "../../../../framework/foundation/mod.ts"
import type { AuthorizationService } from "../../../../framework/modules/authorization/mod.ts"
import type { GeneralLedgerService } from "../../accounting/mod.ts"
import type { BillingService } from "../../billing/mod.ts"
import { SettlementCapabilities } from "./capabilities.ts"
import type { makeCashDays } from "./cash-days.ts"
import { type Payment, ReversePaymentInput } from "./contract.ts"
import { type PaymentNotFound, PaymentReversalRefused } from "./errors.ts"

const isPositive = (amount: string) => requireExactMajorToMinor(amount, 2) > 0n

/** The documents a payment settled, and for a refund the credit notes it gave back. */
const settledDocuments = ({ allocations, claims }: Payment) => [
  ...allocations.map(({ invoiceId }) => invoiceId),
  ...(claims ?? []).flatMap((claim) => ("creditNoteId" in claim ? [claim.creditNoteId] : [])),
]

/** Undoes a whole payment on a later day, with everything it did (ADR-0209). */
export const makePaymentReversal = ({
  database,
  authorization,
  ledger,
  billing,
  cashDays,
  loadPayment,
}: {
  readonly database: DatabaseService
  readonly authorization: AuthorizationService
  readonly ledger: GeneralLedgerService
  readonly billing: BillingService
  readonly cashDays: ReturnType<typeof makeCashDays>
  readonly loadPayment: (
    tenantId: string,
    paymentId: string,
    lock?: boolean,
  ) => Effect.Effect<Payment, PaymentNotFound | DatabaseFailure>
}) => {
  type Input = Schema.Schema.Type<typeof ReversePaymentInput>

  const refuse = (
    { tenantId, paymentId }: Pick<Input, "tenantId" | "paymentId">,
    reason: PaymentReversalRefused["reason"],
  ) => Effect.fail(new PaymentReversalRefused({ tenantId, paymentId, reason }))

  /** Its own entry and those that moved an advance, with the last day one of them was made. */
  const usesOf = ({ tenantId, id, journalEntryId, paymentDate }: Payment) =>
    database
      .query(
        (db) =>
          db
            .select({
              allocatedOn: paymentAllocations.allocatedOn,
              entryId: paymentAllocations.journalEntryId,
            })
            .from(paymentAllocations)
            .where(
              and(eq(paymentAllocations.tenantId, tenantId), eq(paymentAllocations.paymentId, id)),
            ),
        "settlement.payment_reversal.uses",
      )
      .pipe(
        Effect.map((uses) => ({
          lastUsedOn: uses.reduce(
            (last, { allocatedOn }) => (allocatedOn > last ? allocatedOn : last),
            paymentDate,
          ),
          entryIds: [
            ...new Set([
              journalEntryId,
              ...uses.flatMap(({ entryId }) => (entryId === null ? [] : [entryId])),
            ]),
          ],
        })),
      )

  /** What a refund took from payments is left of them again, in the order that refunds lock them. */
  const giveClaimsBack = Effect.fnUntraced(function* ({ tenantId, claims }: Payment) {
    const taken = (claims ?? [])
      .flatMap((claim) => ("paymentId" in claim ? [claim] : []))
      .toSorted((left, right) => left.paymentId.localeCompare(right.paymentId))

    for (const { paymentId, amount } of taken)
      yield* database.query(
        (db) =>
          db
            .update(payments)
            .set({ unallocatedAmount: sql`${payments.unallocatedAmount} + ${amount}` })
            .where(and(eq(payments.tenantId, tenantId), eq(payments.id, paymentId))),
        "settlement.payment_reversal.claim",
      )
  })

  const reverse = Effect.fnUntraced(function* (input: Input) {
    const { principal, tenantId, paymentId, reversedOn, reason } = input
    const { legalEntityId } = yield* loadPayment(tenantId, paymentId)
    // A count of the day waits for this reversal, or the reversal for the count (ADR-0193).
    yield* cashDays.lock({ tenantId, legalEntityId }, "pay")
    const payment = yield* loadPayment(tenantId, paymentId, true)

    if (payment.reversal !== undefined)
      return payment.reversal.reversedOn === reversedOn && payment.reversal.reason === reason
        ? payment
        : yield* refuse(input, "already_reversed")

    if (isPositive(payment.refundedAmount)) return yield* refuse(input, "refunded")
    const { lastUsedOn, entryIds } = yield* usesOf(payment)

    if (reversedOn < lastUsedOn) return yield* refuse(input, "before_use")

    const entry = yield* ledger.postDocumentReversal({
      principal,
      tenantId,
      legalEntityId,
      postingDate: reversedOn,
      reference: `settlement/payment-reversal/${paymentId}`,
      description: `${payment.number}: ${reason}`,
      source: { type: "settlement.payment_reversal", id: paymentId },
      entryIds,
    })

    yield* cashDays.requireOpen(payment, {
      day: reversedOn,
      accountIds: entry.lines.map(({ accountId }) => accountId),
    })

    for (const invoiceId of settledDocuments(payment).toSorted())
      yield* billing.releaseSettlement({
        principal,
        tenantId,
        invoiceId,
        source: { type: "settlement.payment", id: paymentId },
        releasedOn: reversedOn,
      })

    yield* giveClaimsBack(payment)
    yield* database.transaction(async (tx) => {
      await tx.insert(paymentReversals).values({
        tenantId,
        paymentId,
        reversedOn,
        reason,
        journalEntryId: entry.id,
        reversedBy: principal.userAccountId,
      })
      await tx
        .update(payments)
        .set({ unallocatedAmount: "0" })
        .where(and(eq(payments.tenantId, tenantId), eq(payments.id, paymentId)))
    }, "settlement.payment_reversal.insert")

    return yield* loadPayment(tenantId, paymentId)
  })

  return Effect.fn("SettlementService.reversePayment")(function* (
    input: Schema.Codec.Encoded<typeof ReversePaymentInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ReversePaymentInput)(input)
    const { principal, tenantId, paymentId } = decoded
    const { legalEntityId } = yield* loadPayment(tenantId, paymentId)

    yield* authorization.authorize({
      principal,
      tenantId,
      legalEntityId,
      capability: SettlementCapabilities.paymentReverse,
    })

    return yield* database.withTransaction(reverse(decoded), "settlement.payment_reversal.atomic")
  })
}
