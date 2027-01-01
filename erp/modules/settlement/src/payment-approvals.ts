import { and, eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { paymentRequests } from "../../../../db/schema/settlement.ts"
import {
  type DatabaseService,
  formatSignedMinor,
  requireExactMajorToMinor,
} from "../../../../framework/foundation/mod.ts"
import type { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { ApprovalServiceContract } from "../../../../framework/modules/approvals/mod.ts"
import {
  type Allocation,
  type Payment,
  PaymentApprovalSubject,
  type PaymentRequest,
  RequestedPayment,
} from "./contract.ts"
import type { Payees } from "./payees.ts"
import { PaymentApprovalRequired, PaymentRequestChanged, PaymentRequestNotFound } from "./errors.ts"

/** A payment as it is asked for or recorded. */
export type OutgoingMoney = Pick<
  Payment,
  "tenantId" | "legalEntityId" | "partyId" | "direction" | "purpose" | "source" | "amount"
> & {
  readonly principal: Schema.Schema.Type<typeof Principal>
  readonly paymentId?: string | undefined
  readonly paymentDate: string
  readonly cashAccountId?: string | undefined
  readonly payeeAccountId?: string | undefined
}

type Allocations = ReadonlyArray<Schema.Schema.Type<typeof Allocation>>

type PayeeAccounts = Effect.Success<ReturnType<Payees["reader"]["read"]>>

type Named = PayeeAccounts[number] | undefined

const { subjectType } = PaymentApprovalSubject

const [{ choices: payees }, { choices: accountStates }] = PaymentApprovalSubject.measures

type PayeeFacts = {
  readonly payee: (typeof payees)[number]
  readonly bank_account: (typeof accountStates)[number]
}

/** What this legal entity paid the party before, the latest first; null where no account was named. */
type Before = ReadonlyArray<{ readonly at: string; readonly bankAccountId: string | null }>

/** What a payment states of its payee: whether it was paid before, and to an account that is used (ADR-0258). */
export const payeeFacts = (accounts: PayeeAccounts, named: Named, before: Before): PayeeFacts => {
  const lastPaidAt = before[0] === undefined ? undefined : new Date(before[0].at)
  const paidTo = new Set(before.flatMap(({ bankAccountId }) => bankAccountId ?? []))

  // Without a named account the money may go to any of them.
  const counted = named === undefined ? accounts : [named]

  // An account next to the one that was used is a change, also when it is an old one.
  const isChange = ({ id, createdAt }: PayeeAccounts[number]) =>
    !paidTo.has(id) &&
    (lastPaidAt === undefined || createdAt > lastPaidAt || (named !== undefined && paidTo.size > 0))

  return {
    payee: lastPaidAt === undefined ? "new" : "known",
    bank_account: counted.some(({ confirmedAt }) => confirmedAt === null)
      ? "unconfirmed"
      : counted.some(isChange)
        ? "changed"
        : "settled",
  }
}

/** Whether a payee gives more reason to look now than when the approval was asked for. */
export const isRiskier = (now: PayeeFacts, approved: Readonly<Record<string, string>>) =>
  payees.indexOf(now.payee) > payees.findIndex((choice) => choice === approved["payee"]) ||
  accountStates.indexOf(now.bank_account) >
    accountStates.findIndex((choice) => choice === approved["bank_account"])

const amountOf = (value: string) => formatSignedMinor(requireExactMajorToMinor(value, 2), 2)

const Content = Schema.fromJsonString(RequestedPayment)

/** Everything an approver was shown but the day, so that two spellings of one payment are equal. */
export const paymentContent = (
  money: OutgoingMoney,
  allocations: Allocations,
  accounts: ReadonlyArray<{ readonly id: string }>,
  named: Named,
) =>
  JSON.stringify({
    legalEntityId: money.legalEntityId.toLowerCase(),
    partyId: money.partyId.toLowerCase(),
    source:
      money.source === undefined
        ? null
        : { type: money.source.type, id: money.source.id.toLowerCase() },
    amount: amountOf(money.amount),
    cashAccountId: money.cashAccountId?.toLowerCase() ?? null,
    allocations: allocations
      .map(({ invoiceId, amount }) => ({
        invoiceId: invoiceId.toLowerCase(),
        amount: amountOf(amount),
      }))
      .toSorted((left, right) => (left.invoiceId < right.invoiceId ? -1 : 1)),
    payeeAccount:
      named === undefined
        ? null
        : {
            bankAccountId: named.id,
            bankName: named.bankName,
            accountNumber: named.accountNumber,
            accountHolder: named.accountHolder,
          },
    bankAccountIds: accounts.map(({ id }) => id).toSorted(),
  })

/** Asks for the approval of money that leaves, and checks it before the money is recorded. */
export const makePaymentApprovals = (
  database: DatabaseService,
  approvals: ApprovalServiceContract,
  payees: Payees,
) => {
  /** What the policy asks of a payment; undefined when no step covers it. */
  const needed = Effect.fnUntraced(function* (money: OutgoingMoney) {
    const { principal, tenantId, legalEntityId, amount } = money
    // A payment is recorded in the base currency.
    const subject = { principal, tenantId, subjectType, legalEntityId, amount, currency: null }

    // A measure that is left out counts as met, so this spares the reads where no step could apply.
    if (!(yield* approvals.isRequired(subject))) return undefined

    const named = yield* payees.named(money)

    const accounts =
      named === undefined ? yield* payees.reader.read(tenantId, money.partyId) : [named]

    const facts = payeeFacts(accounts, named, yield* payees.paid(money))

    return (yield* approvals.isRequired({ ...subject, measures: facts }))
      ? { subject, accounts, named, facts }
      : undefined
  })

  const recordOf = (tenantId: string, approvalRequestId: string) =>
    database
      .query(
        (db) =>
          db
            .select()
            .from(paymentRequests)
            .where(
              and(
                eq(paymentRequests.tenantId, tenantId),
                eq(paymentRequests.approvalRequestId, approvalRequestId),
              ),
            ),
        "settlement.payment_request.find",
      )
      .pipe(Effect.map(([row]) => row))

  /** The approved request of a payment; anything else refuses it. */
  const approvedRequest = Effect.fnUntraced(function* (money: OutgoingMoney) {
    const { principal, tenantId } = money
    const paymentId = money.paymentId ?? null

    const approval =
      paymentId === null
        ? null
        : yield* approvals.getForSubject({ principal, tenantId, subjectType, subjectId: paymentId })

    return approval?.status === "approved"
      ? approval
      : yield* Effect.fail(
          new PaymentApprovalRequired({ tenantId, paymentId, status: approval?.status ?? null }),
        )
  })

  /** Refuses the payment unless its approval stands for exactly this, on the day asked or later. */
  const check = Effect.fnUntraced(function* (money: OutgoingMoney, allocations: Allocations) {
    if (money.direction !== "outgoing" || money.purpose === "refund") return

    const need = yield* needed(money)

    if (need === undefined) return

    const { tenantId } = money
    const { id: requestId, subjectId: paymentId, measures } = yield* approvedRequest(money)
    const asked = yield* recordOf(tenantId, requestId)

    if (
      asked?.content !== paymentContent(money, allocations, need.accounts, need.named) ||
      money.paymentDate < asked.paymentDate ||
      isRiskier(need.facts, measures)
    ) {
      return yield* Effect.fail(new PaymentRequestChanged({ tenantId, paymentId, requestId }))
    }

    // Its approver may have taken it back since it was read; the money is recorded in this transaction.
    if (!(yield* approvals.useDecision({ principal: money.principal, tenantId, requestId }))) {
      return yield* Effect.fail(
        new PaymentApprovalRequired({ tenantId, paymentId, status: "pending" }),
      )
    }
  })

  /** Submits the request, or returns the one that counts; null when the policy asks for none. */
  const request = Effect.fnUntraced(function* (
    money: OutgoingMoney & { readonly paymentId: string },
    allocations: Allocations,
    reason: string,
  ) {
    const need = yield* needed(money)

    if (need === undefined) return null

    const { tenantId, paymentId, legalEntityId, paymentDate } = money

    const approval = yield* approvals
      .submit({
        ...need.subject,
        subjectId: paymentId,
        measures: need.facts,
        // The second look at an account is not the first one again (SET-PAYEE-1).
        contributors: need.accounts.flatMap(({ createdBy, confirmedAt }) =>
          createdBy === null || confirmedAt !== null ? [] : [createdBy],
        ),
        reason,
      })
      .pipe(
        // The request under this id is of a payment of another legal entity.
        Effect.catchTag("ApprovalLegalEntityMismatch", () =>
          approvals
            .getForSubject({ ...need.subject, subjectId: paymentId })
            .pipe(
              Effect.flatMap((other) =>
                Effect.fail(
                  new PaymentRequestChanged({ tenantId, paymentId, requestId: other!.id }),
                ),
              ),
            ),
        ),
      )

    const content = paymentContent(money, allocations, need.accounts, need.named)

    if (approval.status === "pending") {
      yield* database.query(
        (db) =>
          db
            .insert(paymentRequests)
            .values({
              tenantId,
              approvalRequestId: approval.id,
              paymentId,
              legalEntityId,
              paymentDate,
              content,
            })
            .onConflictDoNothing(),
        "settlement.payment_request.record",
      )
    }

    const asked = yield* recordOf(tenantId, approval.id)

    if (asked?.content !== content || asked.paymentDate !== paymentDate) {
      return yield* Effect.fail(
        new PaymentRequestChanged({ tenantId, paymentId, requestId: approval.id }),
      )
    }

    return approval
  })

  /** The payment that was asked for under an id, as its approver sees it. */
  const find = Effect.fnUntraced(function* (
    scope: Pick<OutgoingMoney, "principal" | "tenantId">,
    paymentId: string,
  ) {
    const { tenantId } = scope
    const approval = yield* approvals.getForSubject({ ...scope, subjectType, subjectId: paymentId })
    const asked = approval === null ? undefined : yield* recordOf(tenantId, approval.id)

    if (approval === null || asked === undefined) {
      return yield* Effect.fail(new PaymentRequestNotFound({ tenantId, paymentId }))
    }

    return {
      paymentId,
      paymentDate: asked.paymentDate,
      payment: yield* Schema.decodeUnknownEffect(Content)(asked.content),
      approval,
    } satisfies PaymentRequest
  })

  return { check, request, find }
}
