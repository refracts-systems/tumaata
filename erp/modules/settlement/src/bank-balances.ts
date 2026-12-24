import { and, count, desc, isNotNull, isNull, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import { bankStatementLines, bankStatements } from "../../../../db/schema/settlement.ts"
import {
  type DatabaseFailure,
  type DatabaseService,
  formatSignedMinor,
  requireSignedMajorToMinor,
} from "../../../../framework/foundation/mod.ts"
import type { GeneralLedgerService } from "../../accounting/mod.ts"
import { type BankAccountScope, ofAccount } from "./bank-repeats.ts"
import type { BankBalances, BankStatementBalances } from "./contract.ts"
import { BankStatementUnbalanced } from "./errors.ts"

const signed = (value: string) => formatSignedMinor(requireSignedMajorToMinor(value, 2), 2)

type StatedBalances = Schema.Schema.Type<typeof BankStatementBalances>

/** Fails unless the opening balance plus the lines is the closing balance (SET-BANK-5). */
export const requireBalanced = (
  tenantId: string,
  balances: StatedBalances | undefined,
  lines: ReadonlyArray<{ readonly amount: string }>,
) => {
  if (balances === undefined) return Effect.void

  const computed = lines.reduce(
    (sum, line) => sum + requireSignedMajorToMinor(line.amount, 2),
    requireSignedMajorToMinor(balances.opening, 2),
  )

  return computed === requireSignedMajorToMinor(balances.closing, 2)
    ? Effect.void
    : Effect.fail(
        new BankStatementUnbalanced({
          tenantId,
          closing: signed(balances.closing),
          computed: formatSignedMinor(computed, 2),
        }),
      )
}

/** The columns of the balances, all empty for a statement without them. */
export const balanceColumns = (balances: StatedBalances | undefined) =>
  balances === undefined
    ? {}
    : {
        periodFrom: balances.from,
        periodTo: balances.to,
        openingBalance: balances.opening,
        closingBalance: balances.closing,
      }

export const balancesOf = ({
  periodFrom,
  periodTo,
  openingBalance,
  closingBalance,
}: typeof bankStatements.$inferSelect): StatedBalances | null =>
  // The database keeps all four or none.
  periodFrom === null
    ? null
    : {
        from: periodFrom,
        to: periodTo!,
        opening: signed(openingBalance!),
        closing: signed(closingBalance!),
      }

type GapRow = {
  readonly statementId: string
  readonly sourceName: string
  readonly from: string
  readonly opening: string
  readonly expected: string
  readonly knownThrough: string
  readonly earlierStatementId: string
  readonly earlierSourceName: string
}

const maxGaps = 100

export const makeBankBalances = (
  database: DatabaseService,
  ledger: Pick<GeneralLedgerService, "accountBalance">,
) => {
  /** The balances of an account by period; the newest statement of a period replaces the others. */
  const stated = (scope: BankAccountScope) => sql`
    select distinct on (period_from, period_to) *
    from ${bankStatements}
    where ${ofAccount(scope)} and period_from is not null
    order by period_from, period_to, id desc`

  /**
   * Where a statement opens with another balance than an earlier one leads to. The earlier one is the
   * statement that starts before it and reaches furthest. When it goes on past that day, as a month
   * does past one of its days, only its lines before the day count.
   */
  const gapsOf = (scope: BankAccountScope) =>
    database.query(
      (db) =>
        db.execute<GapRow>(sql`
          with stated as (${stated(scope)})
          select statement.id as "statementId", statement.source_name as "sourceName",
            statement.period_from::text as "from", statement.opening_balance::text as "opening",
            earlier.balance::text as "expected", earlier.known_through::text as "knownThrough",
            earlier.id as "earlierStatementId", earlier.source_name as "earlierSourceName"
          from stated statement
          cross join lateral (
            select candidate.id, candidate.source_name,
              least(candidate.period_to, statement.period_from - 1) as known_through,
              candidate.opening_balance + coalesce((
                select sum(line.amount) from ${bankStatementLines} line
                where line.tenant_id = candidate.tenant_id and line.statement_id = candidate.id
                  and line.booking_date < statement.period_from
              ), 0) as balance
            from stated candidate
            where candidate.period_from < statement.period_from
            order by known_through desc, candidate.id desc
            limit 1
          ) earlier
          where statement.opening_balance <> earlier.balance
          order by statement.period_from desc, statement.id desc
          limit ${maxGaps}
        `),
      "settlement.bank_balances.gaps",
    )

  /** The last balance the bank stated, beside what the books hold on that day. */
  const lastOf = (scope: BankAccountScope) =>
    Effect.gen(function* () {
      const [last] = yield* database.query(
        (db) =>
          db
            .select()
            .from(bankStatements)
            .where(and(ofAccount(scope), isNotNull(bankStatements.periodTo)))
            .orderBy(desc(bankStatements.periodTo), desc(bankStatements.id))
            .limit(1),
        "settlement.bank_balances.last",
      )

      const balances = last === undefined ? null : balancesOf(last)

      if (last === undefined || balances === null) return null

      const book = yield* ledger.accountBalance({
        tenantId: scope.tenantId,
        legalEntityId: scope.legalEntityId,
        accountId: scope.bankAccountId,
        asOf: balances.to,
      })

      return {
        statementId: last.id,
        sourceName: last.sourceName,
        on: balances.to,
        bank: balances.closing,
        book: signed(book),
      }
    })

  /** What the statements of a bank account say about its balance (SET-BANK-5). */
  const read = (scope: BankAccountScope): Effect.Effect<BankBalances, DatabaseFailure> =>
    Effect.gen(function* () {
      const last = yield* lastOf(scope)
      const gaps = yield* gapsOf(scope)

      const [unstated] = yield* database.query(
        (db) =>
          db
            .select({ total: count() })
            .from(bankStatements)
            .where(and(ofAccount(scope), isNull(bankStatements.periodFrom))),
        "settlement.bank_balances.unstated",
      )

      return {
        last,
        gaps: gaps.map((gap) => ({
          ...gap,
          opening: signed(gap.opening),
          expected: signed(gap.expected),
        })),
        withoutBalances: unstated!.total,
      }
    })

  return { read }
}
