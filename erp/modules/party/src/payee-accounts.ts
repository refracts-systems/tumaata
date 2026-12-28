import { and, asc, eq } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { partyBankAccounts } from "../../../../db/schema/party.ts"
import { Database } from "../../../../framework/foundation/mod.ts"

/**
 * The bank accounts of a party, who entered them, and whether a second person confirmed them. Composed by
 * the runtime for a payment that Settlement has authorized (ADR-0258, ADR-0262).
 */
const makePayeeAccountReader = Effect.gen(function* () {
  const database = yield* Database

  return {
    read: Effect.fn("Party.readPayeeAccounts")(function* (tenantId: string, partyId: string) {
      return yield* database.query(
        (db) =>
          db
            .select({
              id: partyBankAccounts.id,
              bankName: partyBankAccounts.bankName,
              accountNumber: partyBankAccounts.accountNumber,
              accountHolder: partyBankAccounts.accountHolder,
              currency: partyBankAccounts.currency,
              createdBy: partyBankAccounts.createdBy,
              createdAt: partyBankAccounts.createdAt,
              confirmedAt: partyBankAccounts.confirmedAt,
            })
            .from(partyBankAccounts)
            .where(
              and(eq(partyBankAccounts.tenantId, tenantId), eq(partyBankAccounts.partyId, partyId)),
            )
            .orderBy(asc(partyBankAccounts.id)),
        "party.payee_accounts.read",
      )
    }),
  }
})

export const PayeeAccountReader = Context.Service<Effect.Success<typeof makePayeeAccountReader>>(
  "tumaata/Party/PayeeAccountReader",
)

export const PayeeAccountReaderLive = Layer.effect(PayeeAccountReader, makePayeeAccountReader)
