import { and, desc, eq, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"

import {
  bankAccounts,
  cashDrawers,
  paymentPayees,
  paymentReversals,
  payments,
} from "../../../../db/schema/settlement.ts"
import type { DatabaseService } from "../../../../framework/foundation/mod.ts"
import type { PayeeAccountReader } from "../../party/mod.ts"
import type { Payment, PayeeAccountChoice } from "./contract.ts"
import { PayeeAccountRefused } from "./errors.ts"

type Payee = Pick<Payment, "tenantId" | "legalEntityId" | "partyId">

type Money = Payee &
  Pick<Payment, "direction" | "purpose"> & {
    readonly cashAccountId?: string | undefined
    readonly payeeAccountId?: string | undefined
  }

const refuse = (
  { tenantId, partyId, payeeAccountId }: Money,
  reason: PayeeAccountRefused["reason"],
) =>
  Effect.fail(
    new PayeeAccountRefused({ tenantId, partyId, bankAccountId: payeeAccountId ?? null, reason }),
  )

/** To which bank account of a party the money goes (SET-PAYEE-2). */
export const makePayees = (
  database: DatabaseService,
  reader: Effect.Success<typeof PayeeAccountReader>,
) => {
  /** The payments of this legal entity to the party that were not undone, with the account they named. */
  const paid = ({ tenantId, legalEntityId, partyId }: Payee) =>
    database.query(
      (db) =>
        db
          .select({
            at: sql<string>`max(${payments.createdAt})`,
            on: sql<string>`max(${payments.paymentDate})::text`,
            bankAccountId: paymentPayees.bankAccountId,
          })
          .from(payments)
          .leftJoin(
            paymentPayees,
            and(
              eq(paymentPayees.tenantId, payments.tenantId),
              eq(paymentPayees.paymentId, payments.id),
            ),
          )
          .where(
            and(
              eq(payments.tenantId, tenantId),
              eq(payments.legalEntityId, legalEntityId),
              eq(payments.partyId, partyId),
              eq(payments.direction, "outgoing"),
              sql`${payments.purpose} <> 'refund'`,
              sql`not exists (
                select from ${paymentReversals}
                where ${paymentReversals.tenantId} = ${payments.tenantId}
                  and ${paymentReversals.paymentId} = ${payments.id}
              )`,
            ),
          )
          .groupBy(paymentPayees.bankAccountId)
          .orderBy(desc(sql`max(${payments.createdAt})`)),
      "settlement.payee.paid",
    )

  /** The account that a payment names, as it is now; undefined when it names none. */
  const named = Effect.fnUntraced(function* (money: Money) {
    const { payeeAccountId } = money

    if (payeeAccountId === undefined) return undefined

    if (money.direction === "incoming") return yield* refuse(money, "money_comes_in")

    const accounts = yield* reader.read(money.tenantId, money.partyId)
    const account = accounts.find(({ id }) => id === payeeAccountId.toLowerCase())

    return account ?? (yield* refuse(money, "not_theirs"))
  })

  /** Money that leaves a bank account for a supplier names where it goes; cash from a drawer does not. */
  const requireNamed = Effect.fnUntraced(function* (
    money: Money,
    accountIds: ReadonlyArray<string>,
  ) {
    if (
      money.payeeAccountId !== undefined ||
      money.direction === "incoming" ||
      money.purpose === "refund"
    ) {
      return
    }

    const banks = yield* database.transaction(async (tx) => {
      const { tenantId, legalEntityId } = money

      const withStatements = await tx
        .select({ id: bankAccounts.bankAccountId })
        .from(bankAccounts)
        .where(
          and(eq(bankAccounts.tenantId, tenantId), eq(bankAccounts.legalEntityId, legalEntityId)),
        )

      const ofDrawer = await tx
        .select({ id: cashDrawers.bankAccountId })
        .from(cashDrawers)
        .where(
          and(eq(cashDrawers.tenantId, tenantId), eq(cashDrawers.legalEntityId, legalEntityId)),
        )

      return new Set([...withStatements, ...ofDrawer].map(({ id }) => id))
    }, "settlement.payee.banks")

    if (accountIds.some((id) => banks.has(id.toLowerCase()))) return yield* refuse(money, "missing")
  })

  /** Keeps the account as it was when the money left. */
  const keep = Effect.fnUntraced(function* (money: Money, paymentId: string) {
    const account = yield* named(money)

    if (account === undefined) return

    yield* database.query(
      (db) =>
        db.insert(paymentPayees).values({
          tenantId: money.tenantId,
          paymentId,
          bankAccountId: account.id,
          bankName: account.bankName,
          accountNumber: account.accountNumber,
          accountHolder: account.accountHolder,
        }),
      "settlement.payee.keep",
    )
  })

  /** The accounts to choose from; the one that was paid last is proposed, or the only confirmed one. */
  const choices = Effect.fnUntraced(function* (payee: Payee) {
    const accounts = yield* reader.read(payee.tenantId, payee.partyId)
    const before = (yield* paid(payee)).filter(({ bankAccountId }) => bankAccountId !== null)
    const confirmed = accounts.filter(({ confirmedAt }) => confirmedAt !== null)
    const [last] = before

    const proposed = last?.bankAccountId ?? (confirmed.length === 1 ? confirmed[0]!.id : undefined)

    return accounts.map(
      ({
        id,
        bankName,
        accountNumber,
        accountHolder,
        currency,
        confirmedAt,
      }): PayeeAccountChoice => ({
        id,
        bankName,
        accountNumber,
        accountHolder,
        currency,
        confirmed: confirmedAt !== null,
        lastPaidOn: before.find(({ bankAccountId }) => bankAccountId === id)?.on ?? null,
        proposed: id === proposed,
      }),
    )
  })

  return { reader, paid, named, requireNamed, keep, choices }
}

export type Payees = ReturnType<typeof makePayees>
