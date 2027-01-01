import { type SQLWrapper, sql } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { type DatabaseFailure, FinancialMajorAmount } from "../../../../framework/foundation/mod.ts"
import type { Principal } from "../../../../framework/modules/auth/mod.ts"
import {
  type DocumentList,
  ListConditionRefused,
  ListEntity,
  type ListField,
  type ListScope,
} from "../../../../framework/modules/list-filters/mod.ts"

/** The most parties that a condition on what they owe can find. */
export const maxOwingParties = 10_000

/** What the unpaid documents of a party come to. Credit notes and advances are not taken off. */
export const PartyBalance = Schema.Struct({
  open: FinancialMajorAmount,
  /** The part that is past its due date. */
  overdue: FinancialMajorAmount,
})

export type PartyBalance = Schema.Schema.Type<typeof PartyBalance>

interface Reader {
  readonly principal: Schema.Schema.Type<typeof Principal>
  readonly tenantId: string
  readonly legalEntityId: string
}

interface Question extends Reader {
  /** `receivable` for what customers owe, `payable` for what suppliers are owed. */
  readonly side: "receivable" | "payable"
  readonly today: string
}

type Failure = DatabaseFailure | Schema.SchemaError

/**
 * What parties owe or are owed, for a list of parties whose owner knows no invoices. Billing answers it, and
 * tells nothing to a reader who may not read its documents.
 */
export interface PartyBalances {
  readonly readable: (reader: Reader) => Effect.Effect<boolean, Failure>
  /** Undefined for a reader who may not know; a party that is not in it owes nothing. */
  readonly of: (
    question: Question & { readonly partyIds: ReadonlyArray<string> },
  ) => Effect.Effect<ReadonlyMap<string, PartyBalance> | undefined, Failure>
  /** The parties with something unpaid or past due, one more than `maxOwingParties` at most. */
  readonly owing: (
    question: Question & { readonly state: "open" | "overdue" },
  ) => Effect.Effect<ReadonlyArray<string>, Failure>
}

export const PartyBalances = Context.Service<PartyBalances>("tumaata/PartyBalances")

/** The field `balance` of a list of parties. A reader who may not read the documents does not have it. */
export const balanceField = (
  balances: PartyBalances,
  scope: ListScope,
  { side, party }: { readonly side: Question["side"]; readonly party: SQLWrapper },
): Effect.Effect<{ readonly balance?: ListField }, Failure | ListConditionRefused> =>
  Effect.gen(function* () {
    if (!(yield* balances.readable(scope))) return {}

    const thatOwe = Effect.fnUntraced(function* (state: "open" | "overdue") {
      if (!scope.asks("balance")) return sql`false`

      const parties = yield* balances.owing({ ...scope, side, state })

      if (parties.length > maxOwingParties) {
        return yield* Effect.fail(
          new ListConditionRefused({
            tenantId: scope.tenantId,
            field: "balance",
            wrong: "value",
            allowed: [`a balance that at most ${String(maxOwingParties)} parties have`],
          }),
        )
      }

      return parties.length === 0
        ? sql`false`
        : sql`${party} = any(${sql.param(`{${parties.join(",")}}`)}::uuid[])`
    })

    const open = yield* thatOwe("open")
    const overdue = yield* thatOwe("overdue")

    // "Has no value" is a party that owes nothing.
    return { balance: { kind: "choice", nullable: true, options: { open, overdue } } }
  })

const nothing: PartyBalance = { open: "0.00", overdue: "0.00" }

/** The same list, with what every party on a page owes; null where the reader may not know. */
export const withBalances = <Row extends { readonly partyId: string | null }, E>(
  list: DocumentList<Row, E>,
  side: Question["side"],
) =>
  Effect.gen(function* () {
    const balances = yield* PartyBalances
    const entities = yield* ListEntity

    const extended: DocumentList<Row & { readonly balance: PartyBalance | null }, E> = {
      ...list,
      list: Effect.fn("PartyList.list")(function* (input) {
        const page = yield* list.list(input)
        const { principal, tenantId, legalEntityId } = input
        const { today } = yield* entities.day({ tenantId, legalEntityId })
        const partyIds = page.documents.flatMap(({ partyId }) => partyId ?? [])

        const known = yield* balances.of({
          principal,
          tenantId,
          legalEntityId,
          side,
          today,
          partyIds,
        })

        return {
          ...page,
          documents: page.documents.map((row) => ({
            ...row,
            balance: known === undefined ? null : (known.get(row.partyId ?? "") ?? nothing),
          })),
        }
      }),
    }

    return extended
  })
