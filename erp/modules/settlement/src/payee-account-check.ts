import { and, desc, eq, getColumns, gte, isNotNull, lte, max } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { paymentPayees, payments } from "../../../../db/schema/settlement.ts"
import {
  CalendarDate,
  Database,
  type DatabaseFailure,
  FinancialMajorAmount,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import {
  type AuthorizationDenied,
  AuthorizationService,
} from "../../../../framework/modules/authorization/mod.ts"
import { type PartyBankAccount, PartyContactService } from "../../party/mod.ts"
import { SettlementCapabilities } from "./capabilities.ts"

const Uuid = Schema.String.check(Schema.isUUID())

const Scope = { principal: Principal, tenantId: Uuid, legalEntityId: Uuid }

export const PaymentsToOwnEntryInput = Schema.Struct({
  ...Scope,
  from: CalendarDate,
  to: CalendarDate,
})

export const UnconfirmedPayeesInput = Schema.Struct(Scope)

/** A payment by the person who had entered a bank account of the party that was paid. */
export const PaymentToOwnEntry = Schema.Struct({
  paymentId: Uuid,
  number: Schema.String,
  paymentDate: CalendarDate,
  partyId: Uuid,
  amount: FinancialMajorAmount,
  madeBy: Schema.String,
  /** The accounts this person had entered before the payment; only the named one when it names one. */
  bankAccounts: Schema.Array(
    Schema.Struct({
      id: Uuid,
      bankName: Schema.String,
      accountNumber: Schema.String,
      /** The second person who compared the account, or null while nobody has. */
      confirmedBy: Schema.NullOr(Schema.String),
      confirmedAt: Schema.NullOr(Schema.String),
    }),
  ),
})

export type PaymentToOwnEntry = Schema.Schema.Type<typeof PaymentToOwnEntry>

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

/**
 * Finds on the documents what a duty rule only finds in the rights (ADR-0199 decision 7): one person who
 * entered a bank account and paid its owner. It does not ask whether a rule or an exception exists.
 */
export interface PayeeAccountCheckService {
  /** Such payments in a period, the latest first, also after someone confirmed the account. */
  readonly paymentsToOwnEntry: (
    input: Schema.Codec.Encoded<typeof PaymentsToOwnEntryInput>,
  ) => Effect.Effect<ReadonlyArray<PaymentToOwnEntry>, CommonFailure>
  /** The parties paid that way whose account no second person has confirmed. */
  readonly unconfirmedPayees: (
    input: Schema.Codec.Encoded<typeof UnconfirmedPayeesInput>,
  ) => Effect.Effect<ReadonlyArray<string>, CommonFailure>
}

export const PayeeAccountCheckService = Context.Service<PayeeAccountCheckService>(
  "tumaata/PayeeAccountCheckService",
)

/** As many parties as Party answers for at once. */
const partiesPerRead = 2_000

const makePayeeAccountCheck = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const contacts = yield* PartyContactService

  type Scope = Schema.Schema.Type<typeof UnconfirmedPayeesInput>

  const authorize = (scope: Scope) =>
    authorization.authorize({ ...scope, capability: SettlementCapabilities.reportRead })

  const paidOut = ({ tenantId, legalEntityId }: Scope) =>
    and(
      eq(payments.tenantId, tenantId),
      eq(payments.legalEntityId, legalEntityId),
      eq(payments.direction, "outgoing"),
      isNotNull(payments.createdBy),
    )

  const accountsOf = Effect.fnUntraced(function* (
    { principal, tenantId }: Scope,
    partyIds: Iterable<string>,
  ) {
    const wanted = [...new Set(partyIds)]
    const accounts: Array<PartyBankAccount> = []

    for (let start = 0; start < wanted.length; start += partiesPerRead) {
      accounts.push(
        ...(yield* contacts.listBankAccounts({
          principal,
          tenantId,
          partyIds: wanted.slice(start, start + partiesPerRead),
        })),
      )
    }

    return Map.groupBy(accounts, (account) => account.partyId)
  })

  /** The accounts of the paid party that this person had entered by then. */
  const enteredBy = (
    accounts: ReadonlyArray<PartyBankAccount> | undefined,
    payer: string | null,
    paidAt: Date,
    named: string | null,
  ) =>
    (accounts ?? []).filter(
      ({ id, createdBy, createdAt }) =>
        createdBy === payer && new Date(createdAt) <= paidAt && (named === null || named === id),
    )

  const paymentsToOwnEntry = Effect.fn("PayeeAccountCheckService.paymentsToOwnEntry")(function* (
    input: Schema.Codec.Encoded<typeof PaymentsToOwnEntryInput>,
  ) {
    const { from, to, ...scope } = yield* Schema.decodeUnknownEffect(PaymentsToOwnEntryInput)(input)
    yield* authorize(scope)

    const paid = yield* database.query(
      (db) =>
        db
          .select({ ...getColumns(payments), named: paymentPayees.bankAccountId })
          .from(payments)
          .leftJoin(
            paymentPayees,
            and(
              eq(paymentPayees.tenantId, payments.tenantId),
              eq(paymentPayees.paymentId, payments.id),
            ),
          )
          .where(
            and(paidOut(scope), gte(payments.paymentDate, from), lte(payments.paymentDate, to)),
          )
          .orderBy(desc(payments.paymentDate), desc(payments.number)),
      "settlement.payee_account.payments",
    )

    const accounts = yield* accountsOf(
      scope,
      paid.map(({ partyId }) => partyId),
    )

    return paid.flatMap((payment) => {
      const own = enteredBy(
        accounts.get(payment.partyId),
        payment.createdBy,
        payment.createdAt,
        payment.named,
      )

      return own.length === 0
        ? []
        : [
            {
              paymentId: payment.id,
              number: payment.number,
              paymentDate: payment.paymentDate,
              partyId: payment.partyId,
              amount: payment.amount,
              madeBy: payment.createdBy!,
              bankAccounts: own.map(
                ({ id, bankName, accountNumber, confirmedBy, confirmedAt }) => ({
                  id,
                  bankName,
                  accountNumber,
                  confirmedBy,
                  confirmedAt,
                }),
              ),
            },
          ]
    })
  })

  const unconfirmedPayees = Effect.fn("PayeeAccountCheckService.unconfirmedPayees")(function* (
    input: Schema.Codec.Encoded<typeof UnconfirmedPayeesInput>,
  ) {
    const scope = yield* Schema.decodeUnknownEffect(UnconfirmedPayeesInput)(input)
    yield* authorize(scope)

    const payers = yield* database.query(
      (db) =>
        db
          .select({
            partyId: payments.partyId,
            createdBy: payments.createdBy,
            named: paymentPayees.bankAccountId,
            lastPaidAt: max(payments.createdAt),
          })
          .from(payments)
          .leftJoin(
            paymentPayees,
            and(
              eq(paymentPayees.tenantId, payments.tenantId),
              eq(paymentPayees.paymentId, payments.id),
            ),
          )
          .where(paidOut(scope))
          .groupBy(payments.partyId, payments.createdBy, paymentPayees.bankAccountId),
      "settlement.payee_account.payers",
    )

    const accounts = yield* accountsOf(
      scope,
      payers.map(({ partyId }) => partyId),
    )

    const waiting = payers.flatMap(({ partyId, createdBy, named, lastPaidAt }) =>
      enteredBy(accounts.get(partyId), createdBy, lastPaidAt!, named).some(
        ({ confirmedAt }) => confirmedAt === null,
      )
        ? [partyId]
        : [],
    )

    return [...new Set(waiting)]
  })

  return { paymentsToOwnEntry, unconfirmedPayees } satisfies PayeeAccountCheckService
})

export const PayeeAccountCheckLive = Layer.effect(PayeeAccountCheckService, makePayeeAccountCheck)
