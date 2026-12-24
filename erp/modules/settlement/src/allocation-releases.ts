import { and, asc, eq, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  allocationReleases,
  paymentAllocations,
  payments,
} from "../../../../db/schema/settlement.ts"
import type { DatabaseFailure, DatabaseService } from "../../../../framework/foundation/mod.ts"
import type { AuthorizationService } from "../../../../framework/modules/authorization/mod.ts"
import type { GeneralLedgerService } from "../../accounting/mod.ts"
import type { BillingService } from "../../billing/mod.ts"
import { type Payment, ReleaseAllocationInput } from "./contract.ts"
import { AllocationReleaseRefused, type PaymentNotFound } from "./errors.ts"

type Input = Schema.Schema.Type<typeof ReleaseAllocationInput>

export const releaseOfAllocation = and(
  eq(allocationReleases.tenantId, paymentAllocations.tenantId),
  eq(allocationReleases.paymentId, paymentAllocations.paymentId),
  eq(allocationReleases.invoiceId, paymentAllocations.invoiceId),
  eq(allocationReleases.allocationId, paymentAllocations.id),
)

/** Every use of a payment, in the order they were made, with the day and reason of a release. */
export const usesOfPayment = (
  database: DatabaseService,
  { tenantId, id }: Pick<Payment, "tenantId" | "id">,
) =>
  database.query(
    (db) =>
      db
        .select({
          id: paymentAllocations.id,
          invoiceId: paymentAllocations.invoiceId,
          amount: paymentAllocations.amount,
          allocatedOn: paymentAllocations.allocatedOn,
          entryId: paymentAllocations.journalEntryId,
          releasedOn: allocationReleases.releasedOn,
          releaseReason: allocationReleases.reason,
        })
        .from(paymentAllocations)
        .leftJoin(allocationReleases, releaseOfAllocation)
        .where(and(eq(paymentAllocations.tenantId, tenantId), eq(paymentAllocations.paymentId, id)))
        .orderBy(asc(paymentAllocations.createdAt), asc(paymentAllocations.id)),
    "settlement.payment.uses",
  )

/** Takes one document off a payment that stays, so the amount can settle another (ADR-0216). */
export const makeAllocationRelease = ({
  database,
  ledger,
  billing,
  loadPayment,
  authorizePayment,
}: {
  readonly database: DatabaseService
  readonly ledger: GeneralLedgerService
  readonly billing: BillingService
  readonly loadPayment: (
    tenantId: string,
    paymentId: string,
    lock?: boolean,
  ) => Effect.Effect<Payment, PaymentNotFound | DatabaseFailure>
  readonly authorizePayment: (
    principal: Input["principal"],
    payment: Payment,
  ) => ReturnType<AuthorizationService["authorize"]>
}) => {
  const refuse = (
    { tenantId, paymentId, invoiceId }: Input,
    reason: AllocationReleaseRefused["reason"],
  ) => Effect.fail(new AllocationReleaseRefused({ tenantId, paymentId, invoiceId, reason }))

  /** The advance goes back to where it was held; any other payment never left the account. */
  const giveAdvanceBack = (input: Input, payment: Payment, allocationId: string, entryId: string) =>
    ledger
      .postDocumentReversal({
        principal: input.principal,
        tenantId: input.tenantId,
        legalEntityId: payment.legalEntityId,
        postingDate: input.releasedOn,
        reference: `settlement/allocation-release/${allocationId}`,
        description: `${payment.number}: ${input.reason}`,
        source: { type: "settlement.allocation_release", id: allocationId },
        entryIds: [entryId],
      })
      .pipe(Effect.map(({ id }) => id))

  /** The use to take back, or nothing when the same request took it back before. */
  const useToRelease = Effect.fnUntraced(function* (input: Input, payment: Payment) {
    if (payment.reversal !== undefined) return yield* refuse(input, "reversed")

    // The withheld part was never money, so it cannot be left of the payment.
    if (payment.withholding !== undefined) return yield* refuse(input, "withheld")

    const uses = yield* usesOfPayment(database, payment)
    const ofDocument = uses.filter(({ invoiceId }) => invoiceId === input.invoiceId)
    const use = ofDocument.find(({ releasedOn }) => releasedOn === null)

    if (use === undefined) {
      const repeated = ofDocument.some(
        ({ releasedOn, releaseReason }) =>
          releasedOn === input.releasedOn && releaseReason === input.reason,
      )

      return repeated ? undefined : yield* refuse(input, "not_allocated")
    }

    if (input.releasedOn < use.allocatedOn) return yield* refuse(input, "before_allocation")

    const together = uses.filter(({ entryId }) => entryId !== null && entryId === use.entryId)

    return together.length > 1 ? yield* refuse(input, "posted_together") : use
  })

  const release = Effect.fnUntraced(function* (input: Input) {
    const { principal, tenantId, paymentId, invoiceId, releasedOn, reason } = input
    const payment = yield* loadPayment(tenantId, paymentId, true)
    const use = yield* useToRelease(input, payment)

    if (use === undefined) return payment

    const journalEntryId =
      use.entryId === null ? null : yield* giveAdvanceBack(input, payment, use.id, use.entryId)

    yield* billing.releaseSettlement({
      principal,
      tenantId,
      invoiceId,
      source: { type: "settlement.payment", id: use.id },
      releasedOn,
    })

    yield* database.transaction(async (tx) => {
      await tx.insert(allocationReleases).values({
        tenantId,
        paymentId,
        invoiceId,
        allocationId: use.id,
        releasedOn,
        reason,
        journalEntryId,
        releasedBy: principal.userAccountId,
      })
      await tx
        .update(payments)
        .set({ unallocatedAmount: sql`${payments.unallocatedAmount} + ${use.amount}` })
        .where(and(eq(payments.tenantId, tenantId), eq(payments.id, paymentId)))
    }, "settlement.allocation_release.insert")

    return yield* loadPayment(tenantId, paymentId)
  })

  return Effect.fn("SettlementService.releaseAllocation")(function* (
    input: Schema.Codec.Encoded<typeof ReleaseAllocationInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ReleaseAllocationInput)(input)
    const payment = yield* loadPayment(decoded.tenantId, decoded.paymentId)
    yield* authorizePayment(decoded.principal, payment)

    return yield* database.withTransaction(release(decoded), "settlement.allocation_release.atomic")
  })
}
