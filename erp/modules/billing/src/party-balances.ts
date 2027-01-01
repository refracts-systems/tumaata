import { and, eq, inArray, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { invoices } from "../../../../db/schema/billing.ts"
import { Database } from "../../../../framework/foundation/mod.ts"
import { AuthorizationService } from "../../../../framework/modules/authorization/mod.ts"
import { maxOwingParties, PartyBalances } from "../../party/mod.ts"
import { BillingCapabilities } from "./capabilities.ts"

type Readable = Parameters<PartyBalances["readable"]>[0]

type Question = Omit<Parameters<PartyBalances["owing"]>[0], "state">

// Written out, so that the partial indexes of the open documents are used.
const kindOf = {
  receivable: sql`${invoices.kind} = 'customer_invoice'`,
  payable: sql`${invoices.kind} = 'supplier_bill'`,
}

const unpaid = ({ tenantId, legalEntityId, side }: Question) =>
  and(
    eq(invoices.tenantId, tenantId),
    eq(invoices.legalEntityId, legalEntityId),
    kindOf[side],
    sql`${invoices.openAmount} > 0`,
  )

const pastDue = (today: string) => sql`${invoices.dueDate} < ${today}::date`

/** What parties owe or are owed on unpaid documents, for the lists of customers and suppliers (BIL-LIST-7). */
export const PartyBalancesLive = Layer.effect(
  PartyBalances,
  Effect.gen(function* () {
    const database = yield* Database
    const authorization = yield* AuthorizationService

    const readable = ({ principal, tenantId, legalEntityId }: Readable) =>
      authorization
        .authorize({
          principal,
          tenantId,
          legalEntityId,
          capability: BillingCapabilities.documentRead,
        })
        .pipe(
          Effect.as(true),
          Effect.catchTag("AuthorizationDenied", () => Effect.succeed(false)),
        )

    return {
      readable: Effect.fn("PartyBalances.readable")(readable),
      of: Effect.fn("PartyBalances.of")(function* (question) {
        if (!(yield* readable(question))) return undefined

        if (question.partyIds.length === 0) return new Map()

        const rows = yield* database.query(
          (db) =>
            db
              .select({
                partyId: invoices.partyId,
                open: sql<string>`sum(${invoices.openAmount})::text`,
                overdue: sql<string>`coalesce(
                  sum(${invoices.openAmount}) filter (where ${pastDue(question.today)}), 0
                )::numeric(24, 2)::text`,
              })
              .from(invoices)
              .where(and(unpaid(question), inArray(invoices.partyId, [...question.partyIds])))
              .groupBy(invoices.partyId),
          "billing.party_balance.of",
        )

        return new Map(rows.map(({ partyId, ...balance }) => [partyId, balance]))
      }),
      owing: Effect.fn("PartyBalances.owing")(function* (question) {
        const rows = yield* database.query(
          (db) =>
            db
              .selectDistinct({ partyId: invoices.partyId })
              .from(invoices)
              .where(
                and(
                  unpaid(question),
                  question.state === "overdue" ? pastDue(question.today) : undefined,
                ),
              )
              .limit(maxOwingParties + 1),
          "billing.party_balance.owing",
        )

        return rows.map(({ partyId }) => partyId)
      }),
    } satisfies PartyBalances
  }),
)
