import { and, asc, count, desc, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import {
  bankLineMatches,
  bankStatementLines,
  bankStatements,
  partyPaymentTerms,
  allocationReleases,
  paymentAllocations,
  paymentPayees,
  paymentReversals,
  payments,
  paymentTerms,
  refundClaims,
} from "../../../../db/schema/settlement.ts"
import {
  addDays,
  Database,
  daysBetween,
  type DrizzleTransaction,
  formatSignedMinor,
  isDatabaseConstraint,
  omitUndefined,
  requireExactMajorToMinor,
  SpreadsheetReader,
  uuidv7,
  typedKeys,
} from "../../../../framework/foundation/mod.ts"
import type { Principal as PrincipalSchema } from "../../../../framework/modules/auth/mod.ts"
import {
  AuthorizationService,
  changeRule,
  legalEntityCommand,
  reachingCommand,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { ApprovalService } from "../../../../framework/modules/approvals/mod.ts"
import { NumberingService } from "../../../../framework/modules/numbering/mod.ts"
import { GeneralLedgerService } from "../../accounting/mod.ts"
import { BillingService, SettlementExceedsOpenAmount } from "../../billing/mod.ts"
import { PayeeAccountReader } from "../../party/mod.ts"
import { makeAllocationRelease, releaseOfAllocation } from "./allocation-releases.ts"
import { makeBankBalances } from "./bank-balances.ts"
import { makeBankImports } from "./bank-imports.ts"
import { countsAsNew, makeBankRepeats } from "./bank-repeats.ts"
import { makeCashDays } from "./cash-days.ts"
import { SettlementCapabilities } from "./capabilities.ts"
import {
  AgingInput,
  AllocatePaymentInput,
  OverdueInput,
  type OverdueDocument,
  AssignPartyTermInput,
  ChangePaymentTermInput,
  ClearPartyTermInput,
  ListPartyTermsInput,
  ListPaymentTermsInput,
  BankReconciliationInput,
  CreatePaymentTermInput,
  ListPaymentsInput,
  FindReferencesInput,
  NumberLookupInput,
  MakePaymentInput,
  MatchBankLineInput,
  type BankLineMatch,
  type Payment,
  type PaymentDirection,
  type PaymentPurpose,
  PayeeAccountsInput,
  PaymentRequestInput,
  ReceivePaymentInput,
  RecordAdvanceInput,
  type RefundClaim,
  RefundInput,
  RequestAdvanceInput,
  RequestPaymentInput,
  ReverseBankMatchInput,
  SettlementService,
  StatementInput,
} from "./contract.ts"
import {
  AllocationBeforePayment,
  AllocationExceedsPayment,
  AllocationMismatch,
  BankLineNotFound,
  BankMatchExceedsAvailable,
  SettlementIdInUse,
  BankMatchMismatch,
  BankMatchNotFound,
  InvalidWithholding,
  PaymentAlreadyAllocated,
  PaymentNotFound,
  PartyTermAlreadyAssigned,
  PaymentTermAlreadyExists,
  PaymentTermNotFound,
  PaymentTermPartyNotFound,
  RefundExceedsClaim,
  RefundMismatch,
} from "./errors.ts"
import { makePaymentApprovals } from "./payment-approvals.ts"
import { makePayees } from "./payees.ts"
import { makePaymentReversal } from "./payment-reversals.ts"

type Principal = Schema.Schema.Type<typeof PrincipalSchema>

const minor = (value: string) => requireExactMajorToMinor(value, 2)

const signedMinor = (value: string) =>
  value.startsWith("-") ? -minor(value.slice(1)) : minor(value)

const major = (value: bigint) => formatSignedMinor(value, 2)
const normalize = (value: string) => major(minor(value))

const rules = {
  incoming: { side: "receivable", kind: "customer_invoice" },
  outgoing: { side: "payable", kind: "supplier_bill" },
} as const

/** A refund flows against the side it belongs to: money out gives back what a customer paid. */
const refunded = {
  incoming: { side: "payable", kind: "supplier_credit_note" },
  outgoing: { side: "receivable", kind: "customer_credit_note" },
} as const

const numbered = {
  incoming: { settlement: "RCV/", advance: "ADV/", refund: "RFR/" },
  outgoing: { settlement: "PAY/", advance: "ADP/", refund: "RFD/" },
} as const

/** Where money waits that settles nothing yet: on its own account when it is an advance. */
const holdingRole = ({ direction, purpose }: Pick<Payment, "direction" | "purpose">) => {
  if (purpose !== "advance") return rules[direction].side

  return direction === "incoming" ? ("customer_advance" as const) : ("supplier_advance" as const)
}

type HeldAs = ReturnType<typeof holdingRole>

/** Money out to a customer has its own capability: paying suppliers does not include it. */
const capabilityFor = (direction: PaymentDirection, purpose: PaymentPurpose) => {
  if (direction === "incoming") return SettlementCapabilities.paymentReceive

  return purpose === "refund"
    ? SettlementCapabilities.refundPay
    : SettlementCapabilities.paymentMake
}

/** One amount on the two sides of an entry: money in is a debit of the first account. */
const transfer = <Debit, Credit>(amount: string, debit: Debit, credit: Credit) => [
  { ...debit, debit: amount, credit: "0" },
  { ...credit, debit: "0", credit: amount },
]

/** The withholding of a receipt; absent unless the payer withheld tax. */
const withholdingOf = (row: typeof payments.$inferSelect) =>
  row.withholdingReference === null || row.withholdingAccountId === null
    ? {}
    : {
        withholding: {
          amount: normalize(row.withheldAmount),
          certificateReference: row.withholdingReference,
          accountId: row.withholdingAccountId,
        },
      }

const normalizeSigned = (value: string) => major(signedMinor(value))

const abs = (value: bigint) => (value < 0n ? -value : value)

/** The cash a payment brought in or sent out: what it settles less any withholding. */
const cashOf = (payment: Payment) =>
  minor(payment.amount) -
  (payment.withholding === undefined ? 0n : minor(payment.withholding.amount))

const isOwnDirection = (line: { readonly amount: bigint }, { direction }: Payment) =>
  line.amount > 0n === (direction === "incoming")

/** Why a line and a payment cannot be matched, if they cannot. */
const matchMismatch = (
  line: { readonly amount: bigint; readonly legalEntityId: string; readonly bankAccountId: string },
  payment: Payment,
) => {
  if (line.legalEntityId !== payment.legalEntityId) return "legal_entity" as const

  if (line.bankAccountId !== payment.cashAccountId) return "bank_account" as const

  // The money of a reversed payment also went back, on a line of the other direction.
  return payment.reversal !== undefined || isOwnDirection(line, payment)
    ? undefined
    : ("direction" as const)
}

type ReceiptInput = Schema.Schema.Type<typeof ReceivePaymentInput>

const withheldOf = (input: Pick<ReceiptInput, "withholding">) =>
  input.withholding === undefined ? 0n : minor(input.withholding.amount)

/** Withheld tax settles documents with the cash, so it must leave cash and be allocated. */
export const checkWithholding = (
  input: Pick<ReceiptInput, "tenantId" | "amount" | "withholding" | "allocations">,
) => {
  const withheld = withheldOf(input)

  const allocated = input.allocations.reduce(
    (sum, allocation) => sum + minor(allocation.amount),
    0n,
  )

  const reason =
    withheld >= minor(input.amount)
      ? ("not_below_payment" as const)
      : withheld > allocated
        ? ("not_allocated" as const)
        : undefined

  return reason === undefined
    ? Effect.void
    : Effect.fail(new InvalidWithholding({ tenantId: input.tenantId, reason }))
}

const cashLine = ({ cashAccountId }: Pick<ReceiptInput, "cashAccountId">) =>
  cashAccountId === undefined ? { role: "cash" as const } : { accountId: cashAccountId }

const withheldColumns = ({ withholding }: Pick<ReceiptInput, "withholding">) =>
  withholding === undefined
    ? {}
    : {
        withheldAmount: withholding.amount,
        withholdingReference: withholding.certificateReference,
        withholdingAccountId: withholding.accountId,
      }

type Money = Pick<
  ReceiptInput,
  | "principal"
  | "tenantId"
  | "legalEntityId"
  | "partyId"
  | "paymentId"
  | "paymentDate"
  | "amount"
  | "cashAccountId"
  | "withholding"
> &
  Pick<Payment, "direction" | "purpose" | "source"> & {
    readonly payeeAccountId?: string | undefined
  }

const REPEATED = ["direction", "purpose", "legalEntityId", "partyId", "paymentDate"] as const

/** Whether a repeated command asks for the payment that was recorded under its id. */
const isSamePayment = (recorded: Payment, asked: Money) =>
  REPEATED.every((field) => recorded[field] === asked[field]) &&
  recorded.source?.id === asked.source?.id &&
  recorded.payeeAccount?.bankAccountId === asked.payeeAccountId?.toLowerCase() &&
  minor(recorded.amount) === minor(asked.amount)

const claimKey = (claim: RefundClaim) =>
  "paymentId" in claim ? claim.paymentId : claim.creditNoteId

/** The journal lines of a refund: what each claim was held as, against cash. */
const refundLines = (
  input: Pick<Payment, "direction" | "amount"> & Pick<ReceiptInput, "cashAccountId">,
  claims: ReadonlyArray<RefundClaim & { readonly role: HeldAs }>,
) => {
  const outgoing = input.direction === "outgoing"

  const amounts = (amount: string, debit: boolean) =>
    debit ? { debit: amount, credit: "0" } : { debit: "0", credit: amount }

  return [
    ...Map.groupBy(claims, (claim) => claim.role)
      .entries()
      .map(([role, held]) => ({
        role,
        ...amounts(major(held.reduce((sum, claim) => sum + minor(claim.amount), 0n)), outgoing),
      })),
    { ...cashLine(input), ...amounts(input.amount, !outgoing) },
  ]
}

/** The journal lines of a payment: cash against the control account, withholding as a claim. */
export const paymentLines = (
  direction: PaymentDirection,
  input: Pick<ReceiptInput, "cashAccountId" | "amount" | "withholding">,
  role: HeldAs = rules[direction].side,
) => {
  const cash = cashLine(input)
  const counter = { role }

  if (direction === "outgoing") return transfer(input.amount, counter, cash)

  const withholding = input.withholding

  return [
    { ...cash, debit: major(minor(input.amount) - withheldOf(input)), credit: "0" },
    ...(withholding === undefined
      ? []
      : [{ accountId: withholding.accountId, debit: withholding.amount, credit: "0" }]),
    { ...counter, debit: "0", credit: input.amount },
  ]
}

type PaymentRow = typeof payments.$inferSelect

/** Payments with what each settled, gave back, and got back, in the order of the rows. */
const describePayments = async (
  tx: DrizzleTransaction,
  tenantId: string,
  headers: ReadonlyArray<PaymentRow>,
): Promise<ReadonlyArray<Payment>> => {
  if (headers.length === 0) return []

  const ids = headers.map((header) => header.id)

  const allocations = await tx
    .select({
      paymentId: paymentAllocations.paymentId,
      invoiceId: paymentAllocations.invoiceId,
      amount: paymentAllocations.amount,
      releasedOn: allocationReleases.releasedOn,
      reason: allocationReleases.reason,
      releasedBy: allocationReleases.releasedBy,
    })
    .from(paymentAllocations)
    .leftJoin(allocationReleases, releaseOfAllocation)
    .where(
      and(eq(paymentAllocations.tenantId, tenantId), inArray(paymentAllocations.paymentId, ids)),
    )
    .orderBy(asc(paymentAllocations.invoiceId), asc(paymentAllocations.id))

  const claims = await tx
    .select()
    .from(refundClaims)
    .where(
      and(
        eq(refundClaims.tenantId, tenantId),
        or(inArray(refundClaims.refundId, ids), inArray(refundClaims.paymentId, ids)),
      ),
    )
    .orderBy(asc(refundClaims.id))

  const reversals = await tx
    .select()
    .from(paymentReversals)
    .where(
      and(
        eq(paymentReversals.tenantId, tenantId),
        inArray(paymentReversals.paymentId, [...ids, ...claims.map((claim) => claim.refundId)]),
      ),
    )

  const payeeAccounts = new Map(
    (
      await tx
        .select()
        .from(paymentPayees)
        .where(and(eq(paymentPayees.tenantId, tenantId), inArray(paymentPayees.paymentId, ids)))
    ).map(({ tenantId: _tenantId, paymentId, ...account }) => [paymentId, account]),
  )

  const reversed = new Map(reversals.map((reversal) => [reversal.paymentId, reversal]))

  return headers.map((header) => {
    const { purpose, sourceType, sourceId } = header

    const givenBack = claims
      .filter((claim) => claim.paymentId === header.id && !reversed.has(claim.refundId))
      .reduce((sum, claim) => sum + minor(claim.amount), 0n)

    return {
      id: header.id,
      tenantId: header.tenantId,
      legalEntityId: header.legalEntityId,
      direction: header.direction,
      partyId: header.partyId,
      number: header.number,
      paymentDate: header.paymentDate,
      amount: normalize(header.amount),
      unallocatedAmount: normalize(header.unallocatedAmount),
      cashAccountId: header.cashAccountId,
      journalEntryId: header.journalEntryId,
      ...allocationsOf(allocations.filter((row) => row.paymentId === header.id)),
      purpose,
      refundedAmount: major(givenBack),
      ...omitUndefined({
        source:
          sourceType === null || sourceId === null ? undefined : { type: sourceType, id: sourceId },
        claims:
          purpose === "refund"
            ? claims.flatMap((claim) => (claim.refundId === header.id ? claimOf(claim) : []))
            : undefined,
        reversal: reversalOf(reversed.get(header.id)),
        payeeAccount: payeeAccounts.get(header.id),
      }),
      ...withholdingOf(header),
    }
  })
}

/** What a payment settles, and what was taken off it again. */
const allocationsOf = (
  rows: ReadonlyArray<{
    readonly invoiceId: string
    readonly amount: string
    readonly releasedOn: string | null
    readonly reason: string | null
    readonly releasedBy: string | null
  }>,
): Pick<Payment, "allocations" | "released"> => {
  const settled = (row: (typeof rows)[number]) => ({
    invoiceId: row.invoiceId,
    amount: normalize(row.amount),
  })

  const released = rows.flatMap((row) =>
    // The database keeps the three of them together.
    row.releasedOn === null
      ? []
      : [
          {
            ...settled(row),
            releasedOn: row.releasedOn,
            reason: row.reason!,
            releasedBy: row.releasedBy!,
          },
        ],
  )

  return {
    allocations: rows.flatMap((row) => (row.releasedOn === null ? [settled(row)] : [])),
    ...omitUndefined({ released: released.length === 0 ? undefined : released }),
  }
}

const reversalOf = (row: typeof paymentReversals.$inferSelect | undefined) =>
  row === undefined
    ? undefined
    : {
        reversedOn: row.reversedOn,
        reason: row.reason,
        reversedBy: row.reversedBy,
        journalEntryId: row.journalEntryId,
      }

const claimOf = (row: typeof refundClaims.$inferSelect): ReadonlyArray<RefundClaim> => {
  const amount = normalize(row.amount)

  if (row.paymentId !== null) return [{ paymentId: row.paymentId, amount }]

  return row.creditNoteId === null ? [] : [{ creditNoteId: row.creditNoteId, amount }]
}

type BucketName = "current" | "days1To30" | "days31To60" | "days61To90" | "over90" | "unapplied"

type Buckets = Record<BucketName, bigint>

const emptyBuckets = (): Buckets => ({
  current: 0n,
  days1To30: 0n,
  days31To60: 0n,
  days61To90: 0n,
  over90: 0n,
  unapplied: 0n,
})

/** The aging bucket for a number of days past due. */
const bucketFor = (overdue: number): BucketName => {
  if (overdue <= 0) return "current"

  if (overdue <= 30) return "days1To30"

  if (overdue <= 60) return "days31To60"

  return overdue <= 90 ? "days61To90" : "over90"
}

const formatBuckets = (values: Buckets) => ({
  current: major(values.current),
  days1To30: major(values.days1To30),
  days31To60: major(values.days31To60),
  days61To90: major(values.days61To90),
  over90: major(values.over90),
  unapplied: major(values.unapplied),
  total: major(Object.values(values).reduce((sum, value) => sum + value, 0n)),
})

const sumBuckets = (rows: Iterable<Buckets>) => {
  const totals = emptyBuckets()

  for (const values of rows) {
    for (const key of typedKeys(totals)) totals[key] += values[key]
  }

  return totals
}

export const makeSettlementService = Effect.gen(function* () {
  const database = yield* Database
  const cashDays = makeCashDays(database)
  const authorization = yield* AuthorizationService
  const authorized = scopedCommand(authorization)
  const ofEntity = legalEntityCommand(authorization)
  const reaching = reachingCommand(authorization)
  const ledger = yield* GeneralLedgerService
  const billing = yield* BillingService
  const numbering = yield* NumberingService
  const spreadsheets = yield* SpreadsheetReader
  const bankRepeats = makeBankRepeats(database, authorization)

  const payees = makePayees(database, yield* PayeeAccountReader)
  const paymentApprovals = makePaymentApprovals(database, yield* ApprovalService, payees)

  const bankBalances = makeBankBalances(database, ledger)

  const bankImports = makeBankImports(database, authorization, ledger, spreadsheets, bankRepeats)

  /** The capability for the payment's direction, in the legal entity it was recorded in. */
  const authorizePayment = (
    principal: Principal,
    {
      tenantId,
      legalEntityId,
      direction,
      purpose,
    }: Pick<Payment, "tenantId" | "legalEntityId" | "direction" | "purpose">,
  ) =>
    authorization.authorize({
      principal,
      tenantId,
      legalEntityId,
      capability: capabilityFor(direction, purpose),
    })

  const loadPayment = (tenantId: string, paymentId: string, lock = false) =>
    Effect.gen(function* () {
      const loaded = yield* database.transaction(async (tx) => {
        const query = tx
          .select()
          .from(payments)
          .where(and(eq(payments.tenantId, tenantId), eq(payments.id, paymentId)))

        const header = (await (lock ? query.for("update") : query))[0]

        return header === undefined
          ? undefined
          : (await describePayments(tx, tenantId, [header]))[0]
      }, "settlement.payment.load")

      return loaded ?? (yield* Effect.fail(new PaymentNotFound({ tenantId, paymentId })))
    })

  /** Moves an advance to the documents it now settles; other payments are already on that account. */
  const useAdvance = (
    principal: Principal,
    payment: Payment,
    { id, amount }: { readonly id: string; readonly amount: string },
    postingDate: string,
  ) => {
    if (payment.purpose !== "advance") return Effect.succeed(null)

    const { tenantId, legalEntityId, direction, number } = payment
    const held = { role: holdingRole(payment) }
    const settled = { role: rules[direction].side }

    return ledger
      .postDocumentEntry({
        principal,
        tenantId,
        legalEntityId,
        postingDate,
        reference: `settlement/advance-use/${id}`,
        description: number,
        source: { type: "settlement.advance_use", id },
        lines:
          direction === "incoming"
            ? transfer(amount, held, settled)
            : transfer(amount, settled, held),
      })
      .pipe(Effect.map((journal) => journal.id))
  }

  /** One use of a payment per document, so a release names what it takes back (ADR-0216). */
  const requireUnused = (
    payment: Payment,
    allocations: ReadonlyArray<{ readonly invoiceId: string }>,
  ) => {
    const documents = [...payment.allocations, ...allocations].map(({ invoiceId }) => invoiceId)
    const twice = documents.find((invoiceId, index) => documents.indexOf(invoiceId) !== index)

    return twice === undefined
      ? Effect.void
      : Effect.fail(
          new PaymentAlreadyAllocated({
            tenantId: payment.tenantId,
            paymentId: payment.id,
            invoiceId: twice,
          }),
        )
  }

  /** A document that a payment of this party, side, and legal entity can settle. */
  const settledBy = Effect.fnUntraced(function* (
    principal: Principal,
    payment: Pick<Payment, "id" | "tenantId" | "legalEntityId" | "partyId" | "direction">,
    invoiceId: string,
  ) {
    const { tenantId } = payment
    const document = yield* billing.getDocument({ principal, tenantId, invoiceId })

    if (
      document.kind !== rules[payment.direction].kind ||
      document.partyId !== payment.partyId ||
      document.legalEntityId !== payment.legalEntityId
    ) {
      return yield* Effect.fail(
        new AllocationMismatch({ tenantId, paymentId: payment.id, invoiceId }),
      )
    }

    return document
  })

  /** Applies allocations of a locked payment to billing documents of its party and side. */
  const allocate = (
    principal: Principal,
    payment: Payment,
    allocations: ReadonlyArray<{ readonly invoiceId: string; readonly amount: string }>,
    allocatedOn: string,
  ) =>
    Effect.gen(function* () {
      if (allocatedOn < payment.paymentDate) {
        return yield* Effect.fail(
          new AllocationBeforePayment({
            tenantId: payment.tenantId,
            paymentId: payment.id,
            paymentDate: payment.paymentDate,
            allocatedOn,
          }),
        )
      }

      const requested = allocations.reduce((sum, allocation) => sum + minor(allocation.amount), 0n)

      if (requested > minor(payment.unallocatedAmount)) {
        return yield* Effect.fail(
          new AllocationExceedsPayment({
            tenantId: payment.tenantId,
            paymentId: payment.id,
            unallocated: payment.unallocatedAmount,
            requested: major(requested),
          }),
        )
      }

      yield* requireUnused(payment, allocations)
      const uses = allocations.map((allocation) => ({ ...allocation, id: uuidv7() }))

      for (const allocation of uses) {
        yield* settledBy(principal, payment, allocation.invoiceId)

        yield* billing.applySettlement({
          principal,
          tenantId: payment.tenantId,
          invoiceId: allocation.invoiceId,
          amount: allocation.amount,
          source: { type: "settlement.payment", id: allocation.id },
          settledOn: allocatedOn,
        })
      }

      if (allocations.length === 0) return payment

      const unallocatedAmount = major(minor(payment.unallocatedAmount) - requested)

      const used = yield* Effect.forEach(
        uses,
        Effect.fnUntraced(function* (use) {
          return { ...use, journalEntryId: yield* useAdvance(principal, payment, use, allocatedOn) }
        }),
      )

      yield* database.transaction(async (tx) => {
        await tx.insert(paymentAllocations).values(
          used.map((use) => ({
            ...use,
            tenantId: payment.tenantId,
            paymentId: payment.id,
            allocatedOn,
          })),
        )
        await tx
          .update(payments)
          .set({ unallocatedAmount })
          .where(and(eq(payments.tenantId, payment.tenantId), eq(payments.id, payment.id)))
      }, "settlement.payment.allocate")

      return yield* loadPayment(payment.tenantId, payment.id)
    })

  /** The payment a repeated command recorded before; another one under its id is refused. */
  const recordedBefore = Effect.fnUntraced(function* (input: Money) {
    const { tenantId, paymentId } = input

    if (paymentId === undefined) return undefined

    const recorded = yield* loadPayment(tenantId, paymentId).pipe(
      Effect.map((payment): Payment | undefined => payment),
      Effect.catchTag("PaymentNotFound", () => Effect.succeed(undefined)),
    )

    if (recorded === undefined) return undefined

    yield* authorizePayment(input.principal, recorded)

    return isSamePayment(recorded, input)
      ? recorded
      : yield* Effect.fail(new SettlementIdInUse({ tenantId, id: paymentId }))
  })

  type PostedLines = Parameters<typeof ledger.postDocumentEntry>[0]["lines"]

  /** Numbers, posts, and stores a payment; `unallocated` is what settles nothing yet. */
  const enter = Effect.fnUntraced(function* (
    input: Money,
    lines: PostedLines,
    unallocated: string,
  ) {
    // A count of the day waits for this payment, or this payment for the count (ADR-0193).
    yield* cashDays.lock(input, "pay")

    const { principal, tenantId, legalEntityId, direction, purpose, source } = input
    const paymentId = input.paymentId ?? uuidv7()
    const kind = purpose === "settlement" ? "payment" : purpose

    const allocated = yield* numbering
      .allocate({
        tenantId,
        scopeId: legalEntityId,
        documentType: `settlement.${kind}_${direction}`,
        documentId: paymentId,
        documentDate: input.paymentDate,
        prefix: numbered[direction][purpose],
      })
      .pipe(Effect.catchTag("SchemaError", (error) => Effect.die(error)))

    const journal = yield* ledger.postDocumentEntry({
      principal,
      tenantId,
      legalEntityId,
      postingDate: input.paymentDate,
      reference: `settlement/payment/${paymentId}`,
      description: allocated.number,
      source: { type: "settlement.payment", id: paymentId },
      lines,
    })

    // The posting names the cash account, also when a posting rule chose it.
    const accountIds = journal.lines.map((line) => line.accountId)
    yield* cashDays.requireOpen(input, { day: input.paymentDate, accountIds })
    yield* payees.requireNamed(input, accountIds)

    yield* database.query(
      (db) =>
        db.insert(payments).values({
          id: paymentId,
          tenantId,
          legalEntityId,
          direction,
          purpose,
          partyId: input.partyId,
          number: allocated.number,
          paymentDate: input.paymentDate,
          amount: input.amount,
          unallocatedAmount: unallocated,
          cashAccountId: input.cashAccountId ?? null,
          journalEntryId: journal.id,
          ...withheldColumns(input),
          sourceType: source?.type ?? null,
          sourceId: source?.id ?? null,
          createdBy: principal.userAccountId,
        }),
      "settlement.payment.insert",
    )
    yield* payees.keep(input, paymentId)

    return paymentId
  })

  const record = (input: Money, allocations: ReadonlyArray<Payment["allocations"][number]>) =>
    database.withTransaction(
      Effect.gen(function* () {
        const recorded = yield* recordedBefore(input)

        if (recorded !== undefined) return recorded

        yield* paymentApprovals.check(input, allocations)

        const lines = paymentLines(input.direction, input, holdingRole(input))
        const paymentId = yield* enter(input, lines, input.amount)
        const payment = yield* loadPayment(input.tenantId, paymentId, true)

        return yield* allocate(input.principal, payment, allocations, input.paymentDate)
      }),
      `settlement.payment_${input.direction}.atomic`,
    )

  const receivePayment = Effect.fn("SettlementService.receivePayment")(function* (
    input: Schema.Codec.Encoded<typeof ReceivePaymentInput>,
  ) {
    const decoded = yield* ofEntity(
      ReceivePaymentInput,
      SettlementCapabilities.paymentReceive,
    )(input)

    yield* checkWithholding(decoded)

    return yield* record(
      { ...decoded, direction: "incoming", purpose: "settlement" },
      decoded.allocations,
    )
  })

  const makePayment = Effect.fn("SettlementService.makePayment")(function* (
    input: Schema.Codec.Encoded<typeof MakePaymentInput>,
  ) {
    const decoded = yield* ofEntity(MakePaymentInput, SettlementCapabilities.paymentMake)(input)

    return yield* record(
      { ...decoded, direction: "outgoing", purpose: "settlement" },
      decoded.allocations,
    )
  })

  const recordAdvance = Effect.fn("SettlementService.recordAdvance")(function* (
    input: Schema.Codec.Encoded<typeof RecordAdvanceInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(RecordAdvanceInput)(input)
    const money = { ...decoded, purpose: "advance" as const }
    yield* authorizePayment(decoded.principal, money)

    return yield* record(money, [])
  })

  /** Asks for the approval of money that is not recorded yet; recorded money needs none. */
  const requestApproval = Effect.fnUntraced(function* (
    money: Money & { readonly paymentId: string },
    allocations: ReadonlyArray<Payment["allocations"][number]>,
    reason: string,
  ) {
    const { paymentId } = money

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const recorded = yield* recordedBefore(money)

        if (recorded === undefined) {
          yield* payees.named(money)
          yield* payees.requireNamed(
            money,
            money.cashAccountId === undefined ? [] : [money.cashAccountId],
          )
        }

        return {
          paymentId,
          approval:
            recorded === undefined
              ? yield* paymentApprovals.request(money, allocations, reason)
              : null,
        }
      }),
      "settlement.payment_request.atomic",
    )
  })

  const requestPayment = Effect.fn("SettlementService.requestPayment")(function* (
    input: Schema.Codec.Encoded<typeof RequestPaymentInput>,
  ) {
    const { reason, allocations, ...asked } = yield* ofEntity(
      RequestPaymentInput,
      SettlementCapabilities.paymentMake,
    )(input)

    const { principal, tenantId, paymentId } = asked
    const money = { ...asked, direction: "outgoing", purpose: "settlement" } as const
    const requested = allocations.reduce((sum, { amount }) => sum + minor(amount), 0n)

    if (requested > minor(money.amount)) {
      return yield* Effect.fail(
        new AllocationExceedsPayment({
          tenantId,
          paymentId,
          unallocated: money.amount,
          requested: major(requested),
        }),
      )
    }

    // An approver is not asked about a payment that could not be recorded.
    for (const { invoiceId, amount } of allocations) {
      const { openAmount } = yield* settledBy(principal, { ...money, id: paymentId }, invoiceId)

      if (minor(amount) > minor(openAmount)) {
        return yield* Effect.fail(
          new SettlementExceedsOpenAmount({ tenantId, invoiceId, openAmount, requested: amount }),
        )
      }

      yield* billing.requirePayable({ principal, tenantId, invoiceId })
    }

    return yield* requestApproval(money, allocations, reason)
  })

  const listPayeeAccounts = Effect.fn("SettlementService.listPayeeAccounts")(function* (
    input: Schema.Codec.Encoded<typeof PayeeAccountsInput>,
  ) {
    return yield* payees.choices(
      yield* ofEntity(PayeeAccountsInput, SettlementCapabilities.paymentMake)(input),
    )
  })

  const requestAdvance = Effect.fn("SettlementService.requestAdvance")(function* (
    input: Schema.Codec.Encoded<typeof RequestAdvanceInput>,
  ) {
    const { reason, ...asked } = yield* Schema.decodeUnknownEffect(RequestAdvanceInput)(input)
    const money = { ...asked, purpose: "advance" as const }
    yield* authorizePayment(money.principal, money)

    return yield* requestApproval(money, [], reason)
  })

  const getPaymentRequest = Effect.fn("SettlementService.getPaymentRequest")(function* (
    input: Schema.Codec.Encoded<typeof PaymentRequestInput>,
  ) {
    const { decoded, require } = yield* reaching(
      PaymentRequestInput,
      SettlementCapabilities.reportRead,
    )(input)

    const found = yield* paymentApprovals.find(decoded, decoded.paymentId)
    yield* require(found.payment.legalEntityId)

    return found
  })

  /** Locks what a claim names and checks that so much of it is left for this party. */
  const claimed = Effect.fnUntraced(function* (
    input: Schema.Schema.Type<typeof RefundInput>,
    claim: RefundClaim,
  ) {
    const { principal, tenantId, legalEntityId, partyId, direction, paymentDate } = input
    const { side, kind } = refunded[direction]

    const found: {
      readonly id: string
      readonly partyId: string
      readonly legalEntityId: string
      readonly date: string
      readonly available: string
      readonly theirs: boolean
      readonly role: HeldAs
    } =
      "paymentId" in claim
        ? yield* loadPayment(tenantId, claim.paymentId, true).pipe(
            Effect.map((payment) => ({
              id: payment.id,
              partyId: payment.partyId,
              legalEntityId: payment.legalEntityId,
              date: payment.paymentDate,
              available: payment.unallocatedAmount,
              theirs: payment.purpose !== "refund" && payment.direction !== direction,
              role: holdingRole(payment),
            })),
          )
        : yield* billing.getDocument({ principal, tenantId, invoiceId: claim.creditNoteId }).pipe(
            Effect.map((document) => ({
              id: document.id,
              partyId: document.partyId,
              legalEntityId: document.legalEntityId,
              date: document.invoiceDate,
              available: document.openAmount,
              theirs: document.kind === kind,
              role: side,
            })),
          )

    const refuse = (reason: RefundMismatch["reason"]) =>
      Effect.fail(new RefundMismatch({ tenantId, claimId: found.id, reason }))

    if (!found.theirs || found.partyId !== partyId || found.legalEntityId !== legalEntityId) {
      return yield* refuse("not_theirs")
    }

    if (found.date > paymentDate) return yield* refuse("later_than_refund")

    if (minor(claim.amount) > minor(found.available)) {
      return yield* Effect.fail(
        new RefundExceedsClaim({
          tenantId,
          claimId: found.id,
          available: found.available,
          requested: claim.amount,
        }),
      )
    }

    return { ...claim, role: found.role }
  })

  /** Takes a claim off what is left of the credit note or the payment. */
  const settleClaim = (
    { principal, tenantId, paymentDate }: Schema.Schema.Type<typeof RefundInput>,
    refundId: string,
    claim: RefundClaim,
  ) =>
    "paymentId" in claim
      ? database.query(
          (db) =>
            db
              .update(payments)
              .set({ unallocatedAmount: sql`${payments.unallocatedAmount} - ${claim.amount}` })
              .where(and(eq(payments.tenantId, tenantId), eq(payments.id, claim.paymentId))),
          "settlement.refund.take",
        )
      : billing.applySettlement({
          principal,
          tenantId,
          invoiceId: claim.creditNoteId,
          amount: claim.amount,
          source: { type: "settlement.payment", id: refundId },
          settledOn: paymentDate,
        })

  const refund = Effect.fn("SettlementService.refund")(function* (
    input: Schema.Codec.Encoded<typeof RefundInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(RefundInput)(input)
    const total = decoded.claims.reduce((sum, claim) => sum + minor(claim.amount), 0n)
    const money = { ...decoded, purpose: "refund" as const, amount: major(total) }
    yield* authorizePayment(decoded.principal, money)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const recorded = yield* recordedBefore(money)

        if (recorded !== undefined) return recorded

        // Two refunds that name the same payments lock them in the same order.
        const inOrder = decoded.claims.toSorted((left, right) =>
          claimKey(left).localeCompare(claimKey(right)),
        )

        const claims = yield* Effect.forEach(inOrder, (claim) => claimed(decoded, claim))
        const refundId = yield* enter(money, refundLines(money, claims), "0")

        yield* database.query(
          (db) =>
            db.insert(refundClaims).values(
              claims.map(({ role: _role, ...claim }) => ({
                ...claim,
                tenantId: decoded.tenantId,
                refundId,
              })),
            ),
          "settlement.refund.claims",
        )

        for (const claim of claims) yield* settleClaim(decoded, refundId, claim)

        return yield* loadPayment(decoded.tenantId, refundId)
      }),
      "settlement.refund.atomic",
    )
  })

  const allocatePayment = Effect.fn("SettlementService.allocatePayment")(function* (
    input: Schema.Codec.Encoded<typeof AllocatePaymentInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(AllocatePaymentInput)(input)
    const payment = yield* loadPayment(decoded.tenantId, decoded.paymentId)
    yield* authorizePayment(decoded.principal, payment)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const locked = yield* loadPayment(decoded.tenantId, decoded.paymentId, true)

        return yield* allocate(decoded.principal, locked, decoded.allocations, decoded.allocatedOn)
      }),
      "settlement.payment.allocate.atomic",
    )
  })

  const releaseAllocation = makeAllocationRelease({
    database,
    ledger,
    billing,
    loadPayment,
    authorizePayment,
  })

  const reversePayment = makePaymentReversal({
    database,
    authorization,
    ledger,
    billing,
    cashDays,
    loadPayment,
  })

  const paymentTermSelection = {
    id: paymentTerms.id,
    tenantId: paymentTerms.tenantId,
    code: paymentTerms.code,
    name: paymentTerms.name,
    netDays: paymentTerms.netDays,
  }

  const createPaymentTerm = Effect.fn("SettlementService.createPaymentTerm")(function* (
    input: Schema.Codec.Encoded<typeof CreatePaymentTermInput>,
  ) {
    const decoded = yield* authorized(
      CreatePaymentTermInput,
      SettlementCapabilities.paymentTermConfigure,
    )(input)

    const code = decoded.code.toUpperCase()

    const rows = yield* database
      .query(
        (db) =>
          db
            .insert(paymentTerms)
            .values({
              tenantId: decoded.tenantId,
              code,
              name: decoded.name,
              netDays: decoded.netDays,
            })
            .returning(paymentTermSelection),
        "settlement.payment_term.create",
      )
      .pipe(
        Effect.mapError((error) =>
          isDatabaseConstraint(error, "payment_terms_tenant_code_key")
            ? new PaymentTermAlreadyExists({ tenantId: decoded.tenantId, code })
            : error,
        ),
      )

    return rows[0]!
  })

  const listPaymentTerms = Effect.fn("SettlementService.listPaymentTerms")(function* (
    input: Schema.Codec.Encoded<typeof ListPaymentTermsInput>,
  ) {
    const { tenantId } = yield* authorized(
      ListPaymentTermsInput,
      SettlementCapabilities.paymentTermRead,
    )(input)

    const read = yield* database.transaction(
      async (tx) => ({
        terms: await tx
          .select(paymentTermSelection)
          .from(paymentTerms)
          .where(eq(paymentTerms.tenantId, tenantId))
          .orderBy(asc(paymentTerms.netDays), asc(paymentTerms.code)),
        usage: await tx
          .select({
            paymentTermId: partyPaymentTerms.paymentTermId,
            side: partyPaymentTerms.side,
            parties: count(),
          })
          .from(partyPaymentTerms)
          .where(eq(partyPaymentTerms.tenantId, tenantId))
          .groupBy(partyPaymentTerms.paymentTermId, partyPaymentTerms.side),
      }),
      "settlement.payment_term.list",
    )

    const parties = new Map(
      read.usage.map((row) => [`${row.paymentTermId}/${row.side}`, row.parties]),
    )

    return read.terms.map((term) => ({
      ...term,
      receivableParties: parties.get(`${term.id}/receivable`) ?? 0,
      payableParties: parties.get(`${term.id}/payable`) ?? 0,
    }))
  })

  const changePaymentTerm = Effect.fn("SettlementService.changePaymentTerm")(function* (
    input: Schema.Codec.Encoded<typeof ChangePaymentTermInput>,
  ) {
    const { principal, tenantId, paymentTermId, name, netDays, ...note } = yield* authorized(
      ChangePaymentTermInput,
      SettlementCapabilities.paymentTermConfigure,
    )(input)

    const one = and(eq(paymentTerms.tenantId, tenantId), eq(paymentTerms.id, paymentTermId))

    const rows = yield* changeRule(database, {
      tenantId,
      changedBy: principal.userAccountId,
      rule: "settlement.payment_term",
      subject: paymentTermId,
      note,
      read: database
        .query(
          (db) =>
            db
              .select({ name: paymentTerms.name, netDays: paymentTerms.netDays })
              .from(paymentTerms)
              .where(one),
          "settlement.payment_term.current",
        )
        .pipe(Effect.map(([term]) => term ?? null)),
      write: database.query(
        (db) =>
          db
            .update(paymentTerms)
            .set({ name, netDays, updatedAt: new Date() })
            .where(one)
            .returning(paymentTermSelection),
        "settlement.payment_term.change",
      ),
    })

    if (rows[0] === undefined) {
      return yield* Effect.fail(new PaymentTermNotFound({ tenantId, paymentTermId }))
    }

    return rows[0]
  })

  /** Changes the term of a party on one side together with why (ADR-0277). */
  const changePartyTerm = <Written, WriteError>(
    {
      tenantId,
      partyId,
      side,
      principal,
      reason,
      reference,
    }: Schema.Schema.Type<typeof ClearPartyTermInput>,
    write: Effect.Effect<Written, WriteError>,
  ) =>
    changeRule(database, {
      tenantId,
      changedBy: principal.userAccountId,
      rule: "settlement.party_term",
      subject: `${partyId}/${side}`,
      note: { reason, reference },
      read: database
        .query(
          (db) =>
            db
              .select({ paymentTermId: paymentTerms.id, code: paymentTerms.code })
              .from(partyPaymentTerms)
              .innerJoin(
                paymentTerms,
                and(
                  eq(paymentTerms.tenantId, partyPaymentTerms.tenantId),
                  eq(paymentTerms.id, partyPaymentTerms.paymentTermId),
                ),
              )
              .where(
                and(
                  eq(partyPaymentTerms.tenantId, tenantId),
                  eq(partyPaymentTerms.partyId, partyId),
                  eq(partyPaymentTerms.side, side),
                ),
              ),
          "settlement.party_term.current",
        )
        .pipe(Effect.map(([term]) => term ?? null)),
      write,
    })

  const clearPartyTerm = Effect.fn("SettlementService.clearPartyTerm")(function* (
    input: Schema.Codec.Encoded<typeof ClearPartyTermInput>,
  ) {
    const decoded = yield* authorized(
      ClearPartyTermInput,
      SettlementCapabilities.paymentTermConfigure,
    )(input)

    const { tenantId, partyId, side } = decoded

    yield* changePartyTerm(
      decoded,
      database.query(
        (db) =>
          db
            .delete(partyPaymentTerms)
            .where(
              and(
                eq(partyPaymentTerms.tenantId, tenantId),
                eq(partyPaymentTerms.partyId, partyId),
                eq(partyPaymentTerms.side, side),
              ),
            ),
        "settlement.party_term.clear",
      ),
    )
  })

  const assignPartyTerm = Effect.fn("SettlementService.assignPartyTerm")(function* (
    input: Schema.Codec.Encoded<typeof AssignPartyTermInput>,
  ) {
    const decoded = yield* authorized(
      AssignPartyTermInput,
      SettlementCapabilities.paymentTermConfigure,
    )(input)

    const { tenantId, partyId, side, paymentTermId } = decoded

    const assign = database
      .query((db) => {
        const insert = db
          .insert(partyPaymentTerms)
          .values({ tenantId, partyId, side, paymentTermId })

        const target = [
          partyPaymentTerms.tenantId,
          partyPaymentTerms.partyId,
          partyPaymentTerms.side,
        ]

        return (
          "onlyIfNone" in decoded
            ? insert.onConflictDoNothing({ target })
            : insert.onConflictDoUpdate({
                target,
                set: { paymentTermId, updatedAt: new Date() },
              })
        ).returning({ id: partyPaymentTerms.id })
      }, "settlement.party_term.assign")
      .pipe(
        Effect.mapError((error) => {
          if (isDatabaseConstraint(error, "party_payment_terms_term_fkey", "23503")) {
            return new PaymentTermNotFound({
              tenantId: decoded.tenantId,
              paymentTermId: decoded.paymentTermId,
            })
          }

          if (isDatabaseConstraint(error, "party_payment_terms_party_fkey", "23503")) {
            return new PaymentTermPartyNotFound({
              tenantId: decoded.tenantId,
              partyId: decoded.partyId,
            })
          }

          return error
        }),
      )

    const rows = yield* "onlyIfNone" in decoded ? assign : changePartyTerm(decoded, assign)

    if (rows[0] === undefined) {
      return yield* Effect.fail(new PartyTermAlreadyAssigned({ tenantId, partyId, side }))
    }

    return rows[0]
  })

  const listPartyTerms = Effect.fn("SettlementService.listPartyTerms")(function* (
    input: Schema.Codec.Encoded<typeof ListPartyTermsInput>,
  ) {
    const { tenantId, partyIds } = yield* authorized(
      ListPartyTermsInput,
      SettlementCapabilities.paymentTermRead,
    )(input)

    if (partyIds.length === 0) return []

    return yield* database.query(
      (db) =>
        db
          .select({
            partyId: partyPaymentTerms.partyId,
            side: partyPaymentTerms.side,
            paymentTermId: partyPaymentTerms.paymentTermId,
          })
          .from(partyPaymentTerms)
          .where(
            and(
              eq(partyPaymentTerms.tenantId, tenantId),
              inArray(partyPaymentTerms.partyId, [...partyIds]),
            ),
          ),
      "settlement.party_term.list",
    )
  })

  const unallocatedPayments = (
    tenantId: string,
    legalEntityId: string,
    direction: PaymentDirection,
    asOf: string,
    partyId: string | undefined,
  ) => {
    // What was still unallocated on the as-of date: the amount less allocations and refunds by then.
    const unallocatedAsOf = sql<string>`${payments.amount} - coalesce((
      select sum(${paymentAllocations.amount}) from ${paymentAllocations}
      where ${paymentAllocations.tenantId} = ${payments.tenantId}
        and ${paymentAllocations.paymentId} = ${payments.id}
        and ${paymentAllocations.allocatedOn} <= ${asOf}
        and not exists (
          select from ${allocationReleases} where ${releaseOfAllocation}
            and ${allocationReleases.releasedOn} <= ${asOf}
        )
    ), 0) - coalesce((
      select sum(${refundClaims.amount}) from ${refundClaims}
      join ${payments} refund on refund.tenant_id = ${refundClaims.tenantId}
        and refund.id = ${refundClaims.refundId}
      where ${refundClaims.tenantId} = ${payments.tenantId}
        and ${refundClaims.paymentId} = ${payments.id}
        and refund.payment_date <= ${asOf}
        and not exists (
          select from ${paymentReversals} undone where undone.tenant_id = refund.tenant_id
            and undone.payment_id = refund.id and undone.reversed_on <= ${asOf}
        )
    ), 0)`

    return database.query(
      (db) =>
        db
          .select({ partyId: payments.partyId, unallocated: unallocatedAsOf })
          .from(payments)
          .where(
            and(
              eq(payments.tenantId, tenantId),
              eq(payments.legalEntityId, legalEntityId),
              eq(payments.direction, direction),
              // An advance is not on the account that these reports explain (ADR-0200).
              eq(payments.purpose, "settlement"),
              sql`${unallocatedAsOf} > 0`,
              lte(payments.paymentDate, asOf),
              sql`not exists (
                select from ${paymentReversals}
                where ${paymentReversals.tenantId} = ${payments.tenantId}
                  and ${paymentReversals.paymentId} = ${payments.id}
                  and ${paymentReversals.reversedOn} <= ${asOf}
              )`,
              partyId === undefined ? undefined : eq(payments.partyId, partyId),
            ),
          ),
      "settlement.payment.unallocated",
    )
  }

  /** Net payment days per party for one side; parties without terms are due immediately. */
  const netDaysFor = (tenantId: string, side: "receivable" | "payable", partyIds: string[]) =>
    partyIds.length === 0
      ? Effect.succeed(new Map<string, number>())
      : database
          .query(
            (db) =>
              db
                .select({ partyId: partyPaymentTerms.partyId, netDays: paymentTerms.netDays })
                .from(partyPaymentTerms)
                .innerJoin(
                  paymentTerms,
                  and(
                    eq(paymentTerms.tenantId, partyPaymentTerms.tenantId),
                    eq(paymentTerms.id, partyPaymentTerms.paymentTermId),
                  ),
                )
                .where(
                  and(
                    eq(partyPaymentTerms.tenantId, tenantId),
                    eq(partyPaymentTerms.side, side),
                    inArray(partyPaymentTerms.partyId, partyIds),
                  ),
                ),
            "settlement.party_term.list",
          )
          .pipe(Effect.map((terms) => new Map(terms.map((term) => [term.partyId, term.netDays]))))

  const listPayments = Effect.fn("SettlementService.listPayments")(function* (
    input: Schema.Codec.Encoded<typeof ListPaymentsInput>,
  ) {
    const decoded = yield* ofEntity(ListPaymentsInput, SettlementCapabilities.reportRead)(input)

    return yield* database.transaction(async (tx) => {
      const headers = await tx
        .select()
        .from(payments)
        .where(
          and(
            eq(payments.tenantId, decoded.tenantId),
            eq(payments.legalEntityId, decoded.legalEntityId),
            ...(decoded.direction === undefined ? [] : [eq(payments.direction, decoded.direction)]),
            ...(decoded.partyId === undefined ? [] : [eq(payments.partyId, decoded.partyId)]),
            ...(decoded.purpose === undefined ? [] : [eq(payments.purpose, decoded.purpose)]),
            ...(decoded.sourceId === undefined ? [] : [eq(payments.sourceId, decoded.sourceId)]),
            ...(decoded.unused === true ? [gt(payments.unallocatedAmount, "0")] : []),
            ...(decoded.invoiceId === undefined
              ? []
              : [
                  inArray(
                    payments.id,
                    tx
                      .select({ id: paymentAllocations.paymentId })
                      .from(paymentAllocations)
                      .leftJoin(allocationReleases, releaseOfAllocation)
                      .where(
                        and(
                          isNull(allocationReleases.paymentId),
                          eq(paymentAllocations.tenantId, decoded.tenantId),
                          eq(paymentAllocations.invoiceId, decoded.invoiceId),
                        ),
                      ),
                  ),
                ]),
          ),
        )
        .orderBy(desc(payments.paymentDate), desc(payments.number))
        .limit(decoded.limit ?? 100)

      return describePayments(tx, decoded.tenantId, headers)
    }, "settlement.payment.list")
  })

  const findByNumber = Effect.fn("SettlementService.findByNumber")(function* (
    input: Schema.Codec.Encoded<typeof NumberLookupInput>,
  ) {
    const { decoded, within } = yield* reaching(
      NumberLookupInput,
      SettlementCapabilities.reportRead,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            id: payments.id,
            number: payments.number,
            legalEntityId: payments.legalEntityId,
          })
          .from(payments)
          .where(
            and(
              eq(payments.tenantId, decoded.tenantId),
              eq(payments.number, decoded.number),
              within(payments.legalEntityId),
            ),
          )
          .limit(20),
      "settlement.number.lookup",
    )

    return rows.map((row) => ({ type: "settlement.payment" as const, ...row }))
  })

  const findReferences = Effect.fn("SettlementService.findReferences")(function* (
    input: Schema.Codec.Encoded<typeof FindReferencesInput>,
  ) {
    const { decoded, within } = yield* reaching(
      FindReferencesInput,
      SettlementCapabilities.reportRead,
    )(input)

    if (decoded.ids.length === 0) return []

    return yield* database.query(
      (db) =>
        db
          .select({
            id: payments.id,
            number: payments.number,
            legalEntityId: payments.legalEntityId,
            partyId: payments.partyId,
            amount: payments.amount,
            unallocatedAmount: payments.unallocatedAmount,
            date: payments.paymentDate,
          })
          .from(payments)
          .where(
            and(
              eq(payments.tenantId, decoded.tenantId),
              inArray(payments.id, [...decoded.ids]),
              within(payments.legalEntityId),
            ),
          ),
      "settlement.payment.references",
    )
  })

  const aging = Effect.fn("SettlementService.aging")(function* (
    input: Schema.Codec.Encoded<typeof AgingInput>,
  ) {
    const decoded = yield* ofEntity(AgingInput, SettlementCapabilities.reportRead)(input)
    const items = yield* billing.listOpenItems(decoded)

    const netDays = yield* netDaysFor(decoded.tenantId, decoded.side, [
      ...new Set(items.map((item) => item.partyId)),
    ])

    const rows = new Map<string, Buckets>()

    const row = (partyId: string) => {
      const values = rows.get(partyId) ?? emptyBuckets()
      rows.set(partyId, values)

      return values
    }

    for (const item of items) {
      const amount = signedMinor(item.openAmount)
      // Credit notes are unapplied credit; documents age from their due date.
      const due = item.dueDate ?? addDays(item.invoiceDate, netDays.get(item.partyId) ?? 0)
      const bucket = amount < 0n ? "unapplied" : bucketFor(daysBetween(due, decoded.asOf))
      row(item.partyId)[bucket] += amount
    }

    const direction = decoded.side === "receivable" ? "incoming" : "outgoing"

    for (const payment of yield* unallocatedPayments(
      decoded.tenantId,
      decoded.legalEntityId,
      direction,
      decoded.asOf,
      decoded.partyId,
    )) {
      row(payment.partyId).unapplied -= minor(payment.unallocated)
    }

    return {
      legalEntityId: decoded.legalEntityId,
      side: decoded.side,
      asOf: decoded.asOf,
      rows: [...rows]
        .toSorted(([left], [right]) => left.localeCompare(right))
        .map(([partyId, values]) => ({ partyId, ...formatBuckets(values) })),
      totals: formatBuckets(sumBuckets(rows.values())),
    }
  })

  const listOverdue = Effect.fn("SettlementService.listOverdue")(function* (
    input: Schema.Codec.Encoded<typeof OverdueInput>,
  ) {
    const decoded = yield* ofEntity(OverdueInput, SettlementCapabilities.reportRead)(input)

    const items = yield* billing.listOpenItems(decoded)

    const netDays = yield* netDaysFor(decoded.tenantId, decoded.side, [
      ...new Set(items.map((item) => item.partyId)),
    ])

    return items
      .flatMap((item): ReadonlyArray<OverdueDocument> => {
        const dueDate = item.dueDate ?? addDays(item.invoiceDate, netDays.get(item.partyId) ?? 0)
        const daysOverdue = daysBetween(dueDate, decoded.asOf)

        // Credit notes are negative open items and are never past due.
        return signedMinor(item.openAmount) > 0n && daysOverdue > 0
          ? [
              {
                invoiceId: item.invoiceId,
                partyId: item.partyId,
                number: item.number,
                openAmount: item.openAmount,
                dueDate,
                daysOverdue,
              },
            ]
          : []
      })
      .toSorted((left, right) => right.daysOverdue - left.daysOverdue)
  })

  const customerStatement = Effect.fn("SettlementService.customerStatement")(function* (
    input: Schema.Codec.Encoded<typeof StatementInput>,
  ) {
    const decoded = yield* ofEntity(StatementInput, SettlementCapabilities.reportRead)(input)

    const documents = yield* billing.listDocuments({
      principal: decoded.principal,
      tenantId: decoded.tenantId,
      legalEntityId: decoded.legalEntityId,
      partyId: decoded.partyId,
      side: "receivable",
      to: decoded.to,
    })

    const received = yield* database.query(
      (db) =>
        db
          .select({
            id: payments.id,
            number: payments.number,
            paymentDate: payments.paymentDate,
            amount: payments.amount,
            purpose: payments.purpose,
            reversedOn: paymentReversals.reversedOn,
          })
          .from(payments)
          .leftJoin(
            paymentReversals,
            and(
              eq(paymentReversals.tenantId, payments.tenantId),
              eq(paymentReversals.paymentId, payments.id),
            ),
          )
          .where(
            and(
              eq(payments.tenantId, decoded.tenantId),
              eq(payments.legalEntityId, decoded.legalEntityId),
              eq(payments.partyId, decoded.partyId),
              // What the customer paid, and what was given back to them.
              sql`(${payments.direction} = 'incoming') = (${payments.purpose} <> 'refund')`,
              lte(payments.paymentDate, decoded.to),
            ),
          ),
      "settlement.statement.payments",
    )

    const entries = [
      ...documents.map((document) => ({
        // A document of the previous system enters the statement at the cutover, as in the ledger.
        date: document.openedOn ?? document.invoiceDate,
        kind:
          document.kind === "customer_invoice" ? ("invoice" as const) : ("credit_note" as const),
        documentId: document.id,
        number: document.number,
        amount:
          document.kind === "customer_invoice" ? minor(document.total) : -minor(document.total),
      })),
      ...received.flatMap(({ id: documentId, number, purpose, ...payment }) => {
        const amount = purpose === "refund" ? minor(payment.amount) : -minor(payment.amount)
        const kind = purpose === "settlement" ? ("payment" as const) : purpose
        const entry = { date: payment.paymentDate, kind, documentId, number, amount }
        const { reversedOn } = payment

        return reversedOn === null || reversedOn > decoded.to
          ? [entry]
          : [entry, { ...entry, date: reversedOn, kind: "reversal" as const, amount: -amount }]
      }),
    ].toSorted(
      (left, right) =>
        left.date.localeCompare(right.date) || left.number.localeCompare(right.number),
    )

    const opening = entries
      .filter((entry) => entry.date < decoded.from)
      .reduce((sum, entry) => sum + entry.amount, 0n)

    let balance = opening

    const period = entries
      .values()
      .filter((entry) => entry.date >= decoded.from)
      .map((entry) => {
        balance += entry.amount

        return { ...entry, amount: major(entry.amount), balance: major(balance) }
      })
      .toArray()

    return {
      legalEntityId: decoded.legalEntityId,
      partyId: decoded.partyId,
      from: decoded.from,
      to: decoded.to,
      openingBalance: major(opening),
      entries: period,
      closingBalance: major(balance),
    }
  })

  const matchOf = (row: typeof bankLineMatches.$inferSelect): BankLineMatch => ({
    id: row.id,
    tenantId: row.tenantId,
    lineId: row.lineId,
    paymentId: row.paymentId,
    amount: normalize(row.amount),
    reversed: row.reversedAt !== null,
  })

  /** What active matches already cover of a line, or of a payment on lines of the same sign. */
  const matchedTotal = (
    tenantId: string,
    by: { readonly lineId: string } | { readonly paymentId: string; readonly incoming: boolean },
  ) =>
    database
      .query(
        (db) =>
          db
            .select({ total: sql<string>`coalesce(sum(${bankLineMatches.amount}), 0)` })
            .from(bankLineMatches)
            .innerJoin(
              bankStatementLines,
              and(
                eq(bankStatementLines.tenantId, bankLineMatches.tenantId),
                eq(bankStatementLines.id, bankLineMatches.lineId),
              ),
            )
            .where(
              and(
                eq(bankLineMatches.tenantId, tenantId),
                isNull(bankLineMatches.reversedAt),
                "lineId" in by
                  ? eq(bankLineMatches.lineId, by.lineId)
                  : and(
                      eq(bankLineMatches.paymentId, by.paymentId),
                      sql`(${bankStatementLines.amount} > 0) = ${by.incoming}`,
                    ),
              ),
            ),
        "settlement.bank_match.total",
      )
      .pipe(Effect.map((rows) => minor(rows[0]!.total)))

  /** Locks a statement line and reads the legal entity and bank account of its statement. */
  const lockBankLine = (tenantId: string, lineId: string) =>
    Effect.gen(function* () {
      const [line] = yield* database.query(
        (db) =>
          db
            .select({
              amount: bankStatementLines.amount,
              statementId: bankStatementLines.statementId,
            })
            .from(bankStatementLines)
            .where(
              and(eq(bankStatementLines.tenantId, tenantId), eq(bankStatementLines.id, lineId)),
            )
            .for("update"),
        "settlement.bank_match.line",
      )

      if (line === undefined) return yield* Effect.fail(new BankLineNotFound({ tenantId, lineId }))

      const [statement] = yield* database.query(
        (db) =>
          db
            .select({
              legalEntityId: bankStatements.legalEntityId,
              bankAccountId: bankStatements.bankAccountId,
            })
            .from(bankStatements)
            .where(
              and(eq(bankStatements.tenantId, tenantId), eq(bankStatements.id, line.statementId)),
            ),
        "settlement.bank_match.statement",
      )

      return { amount: signedMinor(line.amount), ...statement! }
    })

  /** The match a retried command already recorded, if the caller gave a match id. */
  const recordedMatch = (tenantId: string, matchId: string | undefined) =>
    matchId === undefined
      ? Effect.succeed(undefined)
      : database
          .query(
            (db) =>
              db
                .select()
                .from(bankLineMatches)
                .where(
                  and(eq(bankLineMatches.tenantId, tenantId), eq(bankLineMatches.id, matchId)),
                ),
            "settlement.bank_match.recorded",
          )
          .pipe(Effect.map(([row]) => (row === undefined ? undefined : matchOf(row))))

  const matchBankLine = Effect.fn("SettlementService.matchBankLine")(function* (
    input: Schema.Codec.Encoded<typeof MatchBankLineInput>,
  ) {
    const { decoded, require } = yield* reaching(
      MatchBankLineInput,
      SettlementCapabilities.bankStatementReconcile,
    )(input)

    const { tenantId, lineId, paymentId } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        // Lock the line, then the payment, so concurrent matches of either serialize.
        const line = yield* lockBankLine(tenantId, lineId)
        yield* require(line.legalEntityId)
        const recorded = yield* recordedMatch(tenantId, decoded.matchId)

        if (recorded !== undefined) {
          // The id can be of a match in another legal entity than the line named now.
          yield* require((yield* loadPayment(tenantId, recorded.paymentId)).legalEntityId)

          if (
            recorded.lineId !== lineId ||
            recorded.paymentId !== paymentId ||
            minor(recorded.amount) !== minor(decoded.amount)
          ) {
            return yield* Effect.fail(new SettlementIdInUse({ tenantId, id: recorded.id }))
          }

          return recorded
        }

        yield* bankRepeats.requireNewLine(tenantId, lineId)

        const payment = yield* loadPayment(tenantId, paymentId, true)
        yield* require(payment.legalEntityId)
        const mismatch = matchMismatch(line, payment)

        if (mismatch !== undefined)
          return yield* Effect.fail(
            new BankMatchMismatch({ tenantId, lineId, paymentId, reason: mismatch }),
          )

        const lineOpen = abs(line.amount) - (yield* matchedTotal(tenantId, { lineId }))
        const incoming = line.amount > 0n

        const paymentOpen =
          cashOf(payment) - (yield* matchedTotal(tenantId, { paymentId, incoming }))

        const available = lineOpen < paymentOpen ? lineOpen : paymentOpen

        if (minor(decoded.amount) > available) {
          return yield* Effect.fail(
            new BankMatchExceedsAvailable({
              tenantId,
              lineId,
              paymentId,
              available: major(available),
              requested: normalize(decoded.amount),
            }),
          )
        }

        const [match] = yield* database.query(
          (db) =>
            db
              .insert(bankLineMatches)
              .values({
                id: decoded.matchId ?? uuidv7(),
                tenantId,
                lineId,
                paymentId,
                amount: decoded.amount,
                matchedBy: decoded.principal.userAccountId,
              })
              .returning(),
          "settlement.bank_match.insert",
        )

        return matchOf(match!)
      }),
      "settlement.bank_match.atomic",
    )
  })

  const reverseBankMatch = Effect.fn("SettlementService.reverseBankMatch")(function* (
    input: Schema.Codec.Encoded<typeof ReverseBankMatchInput>,
  ) {
    const { decoded, require } = yield* reaching(
      ReverseBankMatchInput,
      SettlementCapabilities.bankStatementReconcile,
    )(input)

    const { tenantId, matchId } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        // A match joins a line and a payment of one legal entity.
        const [owner] = yield* database.query(
          (db) =>
            db
              .select({ legalEntityId: payments.legalEntityId })
              .from(bankLineMatches)
              .innerJoin(
                payments,
                and(
                  eq(payments.tenantId, bankLineMatches.tenantId),
                  eq(payments.id, bankLineMatches.paymentId),
                ),
              )
              .where(and(eq(bankLineMatches.tenantId, tenantId), eq(bankLineMatches.id, matchId))),
          "settlement.bank_match.owner",
        )

        if (owner === undefined) {
          return yield* Effect.fail(new BankMatchNotFound({ tenantId, matchId }))
        }

        yield* require(owner.legalEntityId)

        const [reversed] = yield* database.query(
          (db) =>
            db
              .update(bankLineMatches)
              .set({ reversedAt: new Date(), reversedBy: decoded.principal.userAccountId })
              .where(
                and(
                  eq(bankLineMatches.tenantId, tenantId),
                  eq(bankLineMatches.id, matchId),
                  isNull(bankLineMatches.reversedAt),
                ),
              )
              .returning(),
          "settlement.bank_match.reverse",
        )

        if (reversed !== undefined) return matchOf(reversed)

        // Already reversed.
        const [existing] = yield* database.query(
          (db) =>
            db
              .select()
              .from(bankLineMatches)
              .where(and(eq(bankLineMatches.tenantId, tenantId), eq(bankLineMatches.id, matchId))),
          "settlement.bank_match.load",
        )

        return matchOf(existing!)
      }),
      "settlement.bank_match.reverse.atomic",
    )
  })

  const bankReconciliation = Effect.fn("SettlementService.bankReconciliation")(function* (
    input: Schema.Codec.Encoded<typeof BankReconciliationInput>,
  ) {
    const decoded = yield* ofEntity(
      BankReconciliationInput,
      SettlementCapabilities.reportRead,
    )(input)

    const { tenantId, legalEntityId, bankAccountId } = decoded
    const limit = decoded.limit ?? 100

    const matchedOnLine = sql<string>`coalesce((
      select sum(${bankLineMatches.amount}) from ${bankLineMatches}
      where ${bankLineMatches.tenantId} = ${bankStatementLines.tenantId}
        and ${bankLineMatches.lineId} = ${bankStatementLines.id}
        and ${bankLineMatches.reversedAt} is null
    ), 0)`

    const unmatchedOnLine = sql<string>`abs(${bankStatementLines.amount}) - ${matchedOnLine}`

    // In the direction of the payment; what went back of a reversed one counts against it.
    const matchedOnPayment = sql<string>`coalesce((
      select sum(case when (line.amount > 0) = (${payments.direction} = 'incoming')
        then ${bankLineMatches.amount} else -${bankLineMatches.amount} end)
      from ${bankLineMatches}
      join ${bankStatementLines} line on line.tenant_id = ${bankLineMatches.tenantId}
        and line.id = ${bankLineMatches.lineId}
      where ${bankLineMatches.tenantId} = ${payments.tenantId}
        and ${bankLineMatches.paymentId} = ${payments.id}
        and ${bankLineMatches.reversedAt} is null
    ), 0)`

    // A reversed payment moved no money in the end, so it waits only for the other of two lines.
    const unmatchedCash = sql<string>`case when ${paymentReversals.paymentId} is null
      then ${payments.amount} - ${payments.withheldAmount} else 0 end - ${matchedOnPayment}`

    const lines = yield* database.query(
      (db) =>
        db
          .select({
            id: bankStatementLines.id,
            statementId: bankStatementLines.statementId,
            sourceName: bankStatements.sourceName,
            lineNumber: bankStatementLines.lineNumber,
            bookingDate: bankStatementLines.bookingDate,
            description: bankStatementLines.description,
            reference: bankStatementLines.reference,
            amount: bankStatementLines.amount,
            unmatched: unmatchedOnLine,
          })
          .from(bankStatementLines)
          .innerJoin(
            bankStatements,
            and(
              eq(bankStatements.tenantId, bankStatementLines.tenantId),
              eq(bankStatements.id, bankStatementLines.statementId),
            ),
          )
          .where(
            and(
              eq(bankStatements.tenantId, tenantId),
              eq(bankStatements.legalEntityId, legalEntityId),
              eq(bankStatements.bankAccountId, bankAccountId),
              sql`${unmatchedOnLine} > 0`,
              countsAsNew,
            ),
          )
          .orderBy(
            asc(bankStatementLines.bookingDate),
            asc(bankStatementLines.statementId),
            asc(bankStatementLines.lineNumber),
          )
          .limit(limit)
          .offset(decoded.lineOffset ?? 0),
      "settlement.bank_reconciliation.lines",
    )

    const unmatchedPayments = yield* database.query(
      (db) =>
        db
          .select({
            id: payments.id,
            number: payments.number,
            direction: sql<PaymentDirection>`case when ${unmatchedCash} > 0 then ${payments.direction}::text
              when ${payments.direction} = 'incoming' then 'outgoing' else 'incoming' end`,
            partyId: payments.partyId,
            paymentDate: sql<string>`case when ${unmatchedCash} > 0 then ${payments.paymentDate}
              else ${paymentReversals.reversedOn} end::text`,
            unallocatedAmount: payments.unallocatedAmount,
            unmatched: sql<string>`abs(${unmatchedCash})`,
          })
          .from(payments)
          .leftJoin(
            paymentReversals,
            and(
              eq(paymentReversals.tenantId, payments.tenantId),
              eq(paymentReversals.paymentId, payments.id),
            ),
          )
          .where(
            and(
              eq(payments.tenantId, tenantId),
              eq(payments.legalEntityId, legalEntityId),
              eq(payments.cashAccountId, bankAccountId),
              sql`${unmatchedCash} <> 0`,
            ),
          )
          .orderBy(asc(payments.paymentDate), asc(payments.number))
          .limit(limit)
          .offset(decoded.paymentOffset ?? 0),
      "settlement.bank_reconciliation.payments",
    )

    const matches = yield* database.query(
      (db) =>
        db
          .select({
            id: bankLineMatches.id,
            lineId: bankLineMatches.lineId,
            statementId: bankStatementLines.statementId,
            paymentId: bankLineMatches.paymentId,
            paymentNumber: payments.number,
            bookingDate: bankStatementLines.bookingDate,
            description: bankStatementLines.description,
            sourceName: bankStatements.sourceName,
            lineNumber: bankStatementLines.lineNumber,
            reference: bankStatementLines.reference,
            amount: bankLineMatches.amount,
          })
          .from(bankLineMatches)
          .innerJoin(
            bankStatementLines,
            and(
              eq(bankStatementLines.tenantId, bankLineMatches.tenantId),
              eq(bankStatementLines.id, bankLineMatches.lineId),
            ),
          )
          .innerJoin(
            bankStatements,
            and(
              eq(bankStatements.tenantId, bankStatementLines.tenantId),
              eq(bankStatements.id, bankStatementLines.statementId),
            ),
          )
          .innerJoin(
            payments,
            and(
              eq(payments.tenantId, bankLineMatches.tenantId),
              eq(payments.id, bankLineMatches.paymentId),
            ),
          )
          .where(
            and(
              eq(bankStatements.tenantId, tenantId),
              eq(bankStatements.legalEntityId, legalEntityId),
              eq(bankStatements.bankAccountId, bankAccountId),
              isNull(bankLineMatches.reversedAt),
              decoded.afterMatchId === undefined
                ? undefined
                : gt(bankLineMatches.id, decoded.afterMatchId),
            ),
          )
          .orderBy(asc(bankLineMatches.id))
          .limit(limit),
      "settlement.bank_reconciliation.matches",
    )

    const suspectedCount = yield* bankRepeats.countSuspected({
      tenantId,
      legalEntityId,
      bankAccountId,
    })

    return {
      legalEntityId,
      bankAccountId,
      balances: yield* bankBalances.read({ tenantId, legalEntityId, bankAccountId }),
      suspectedCount,
      lines: lines.map((line) => ({
        id: line.id,
        statementId: line.statementId,
        sourceName: line.sourceName,
        lineNumber: line.lineNumber,
        bookingDate: line.bookingDate,
        description: line.description,
        reference: line.reference,
        amount: normalizeSigned(line.amount),
        unmatchedAmount: normalize(line.unmatched),
      })),
      payments: unmatchedPayments.map((payment) => ({
        id: payment.id,
        number: payment.number,
        direction: payment.direction,
        partyId: payment.partyId,
        paymentDate: payment.paymentDate,
        unmatchedCash: normalize(payment.unmatched),
        unallocatedAmount: normalize(payment.unallocatedAmount),
      })),
      matches: matches.map((match) => ({ ...match, amount: normalize(match.amount) })),
    }
  })

  return {
    createPaymentTerm,
    listPaymentTerms,
    changePaymentTerm,
    assignPartyTerm,
    clearPartyTerm,
    listPartyTerms,
    receivePayment,
    makePayment,
    requestPayment,
    listPayeeAccounts,
    requestAdvance,
    getPaymentRequest,
    recordAdvance,
    refund,
    allocatePayment,
    releaseAllocation,
    reversePayment,
    listPayments,
    findByNumber,
    findReferences,
    aging,
    listOverdue,
    customerStatement,
    ...bankImports,
    matchBankLine,
    reverseBankMatch,
    bankReconciliation,
    listBankRepeats: bankRepeats.listBankRepeats,
    decideBankRepeats: bankRepeats.decideBankRepeats,
  } satisfies SettlementService
})

export const SettlementLive = Layer.effect(SettlementService, makeSettlementService)
