import { and, asc, eq, gt, inArray, isNull, max, type SQL, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import {
  bankAccounts,
  bankLineMatches,
  bankLineRepeatDecisions,
  bankLineRepeats,
  bankStatementLines,
  bankStatements,
} from "../../../../db/schema/settlement.ts"
import {
  type DatabaseService,
  type DrizzleTransaction,
  formatSignedMinor,
  requireSignedMajorToMinor,
} from "../../../../framework/foundation/mod.ts"
import {
  type AuthorizationServiceContract,
  legalEntityCommand,
  reachingCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { SettlementCapabilities } from "./capabilities.ts"
import { type BankLineRepeatStatus, BankRepeatsInput, DecideBankRepeatsInput } from "./contract.ts"
import { BankLineNotFound, BankLineRepeatConflict, BankStatementNotFound } from "./errors.ts"

interface ComparedLine {
  readonly bookingDate: string
  readonly amount: string
  readonly description: string
  readonly reference: string | null
}

/** Lines of one day and amount can repeat each other. */
const dayAndAmount = (line: ComparedLine) =>
  `${line.bookingDate} ${requireSignedMajorToMinor(line.amount, 2)}`

const groupByDayAndAmount = <Line extends ComparedLine>(lines: ReadonlyArray<Line>) => {
  const groups = new Map<string, Array<Line>>()

  for (const line of lines) {
    const group = groups.get(dayAndAmount(line))

    if (group === undefined) groups.set(dayAndAmount(line), [line])
    else group.push(line)
  }

  return groups
}

/**
 * Pairs new lines with stored lines of the same day and amount, each stored line once. Lines with the
 * same text pair first, the rest in order, because one bank words a transaction differently in each
 * format. What stays unpaired is new (SET-BANK-4).
 */
export const findRepeatedLines = <Stored extends ComparedLine, New extends ComparedLine>(
  stored: ReadonlyArray<Stored>,
  added: ReadonlyArray<New>,
): ReadonlyArray<{ readonly line: New; readonly earlier: Stored }> => {
  const candidates = groupByDayAndAmount(stored)

  return [...groupByDayAndAmount(added)].flatMap(([key, lines]) => {
    const left = [...(candidates.get(key) ?? [])]

    const sameText = lines.flatMap((line) => {
      const index = left.findIndex(
        (earlier) =>
          earlier.description === line.description && earlier.reference === line.reference,
      )

      return index === -1 ? [] : left.splice(index, 1).map((earlier) => ({ line, earlier }))
    })

    const paired = new Set(sameText.map(({ line }) => line))
    const others = lines.filter((line) => !paired.has(line))

    return [
      ...sameText,
      ...left.slice(0, others.length).map((earlier, index) => ({ line: others[index]!, earlier })),
    ]
  })
}

/** The last decision about the statement line of the outer query, or null. */
const lastDecision = sql<boolean | null>`(
  select ${bankLineRepeatDecisions.repeated} from ${bankLineRepeatDecisions}
  where ${bankLineRepeatDecisions.tenantId} = ${bankStatementLines.tenantId}
    and ${bankLineRepeatDecisions.lineId} = ${bankStatementLines.id}
  order by ${bankLineRepeatDecisions.decisionNumber} desc limit 1
)`

/** Whether the statement line of the outer query is new money: not suspected, or decided separate. */
export const countsAsNew = sql`not exists (
  select 1 from ${bankLineRepeats}
  where ${bankLineRepeats.tenantId} = ${bankStatementLines.tenantId}
    and ${bankLineRepeats.lineId} = ${bankStatementLines.id}
    and coalesce(${lastDecision}, true)
)`

const statusOf = (decision: boolean | null): BankLineRepeatStatus =>
  decision === null ? "suspected" : decision ? "repeated" : "separate"

const statusFilter = {
  suspected: sql`${lastDecision} is null`,
  repeated: sql`${lastDecision}`,
  separate: sql`not ${lastDecision}`,
} satisfies Record<BankLineRepeatStatus, SQL>

export interface BankAccountScope {
  readonly tenantId: string
  readonly legalEntityId: string
  readonly bankAccountId: string
}

export const ofAccount = (scope: BankAccountScope) =>
  and(
    eq(bankStatements.tenantId, scope.tenantId),
    eq(bankStatements.legalEntityId, scope.legalEntityId),
    eq(bankStatements.bankAccountId, scope.bankAccountId),
  )

const statementOfLine = and(
  eq(bankStatements.tenantId, bankStatementLines.tenantId),
  eq(bankStatements.id, bankStatementLines.statementId),
)

const repeatOfLine = and(
  eq(bankLineRepeats.tenantId, bankStatementLines.tenantId),
  eq(bankLineRepeats.lineId, bankStatementLines.id),
)

/** Holds the bank account until commit, so imports and decisions run one at a time (SET-BANK-4). */
export const lockBankAccount = (
  tx: DrizzleTransaction,
  { tenantId, legalEntityId, bankAccountId }: BankAccountScope,
) =>
  tx
    .insert(bankAccounts)
    .values({ tenantId, legalEntityId, bankAccountId })
    .onConflictDoUpdate({
      target: [bankAccounts.tenantId, bankAccounts.legalEntityId, bankAccounts.bankAccountId],
      set: { bankAccountId },
    })

/**
 * The stored lines a new file can repeat: those of its days that nobody confirmed as repeats. A line
 * still suspected is one of them, because it can turn out to be a separate transaction.
 */
export const storedLines = (
  tx: DrizzleTransaction,
  scope: BankAccountScope,
  days: ReadonlyArray<string>,
) =>
  tx
    .select({
      id: bankStatementLines.id,
      bookingDate: bankStatementLines.bookingDate,
      amount: bankStatementLines.amount,
      description: bankStatementLines.description,
      reference: bankStatementLines.reference,
    })
    .from(bankStatementLines)
    .innerJoin(bankStatements, statementOfLine)
    .where(
      and(
        ofAccount(scope),
        inArray(bankStatementLines.bookingDate, [...new Set(days)]),
        sql`not coalesce(${lastDecision}, false)`,
      ),
    )
    .orderBy(asc(bankStatementLines.id))

export const makeBankRepeats = (
  database: DatabaseService,
  authorization: AuthorizationServiceContract,
) => {
  /** The suspected lines of an account or a statement that nobody decided about. */
  const countSuspected = (
    scope: BankAccountScope | { readonly tenantId: string; readonly statementId: string },
  ) =>
    database
      .query(
        (db) =>
          db
            .select({ total: sql<number>`count(*)::int` })
            .from(bankStatementLines)
            .innerJoin(bankStatements, statementOfLine)
            .innerJoin(bankLineRepeats, repeatOfLine)
            .where(
              and(
                "statementId" in scope
                  ? and(
                      eq(bankStatements.tenantId, scope.tenantId),
                      eq(bankStatements.id, scope.statementId),
                    )
                  : ofAccount(scope),
                statusFilter.suspected,
              ),
            ),
        "settlement.bank_repeats.count",
      )
      .pipe(Effect.map(([row]) => row!.total))

  /** Fails if the locked line may not be matched. */
  const requireNewLine = (tenantId: string, lineId: string) =>
    database
      .query(
        (db) =>
          db
            .select({ decision: lastDecision })
            .from(bankStatementLines)
            .innerJoin(bankLineRepeats, repeatOfLine)
            .where(
              and(eq(bankStatementLines.tenantId, tenantId), eq(bankStatementLines.id, lineId)),
            ),
        "settlement.bank_repeats.status",
      )
      .pipe(
        Effect.flatMap(([row]) => {
          const status = row === undefined ? "separate" : statusOf(row.decision)

          return status === "separate"
            ? Effect.void
            : Effect.fail(new BankLineRepeatConflict({ tenantId, lineId, reason: status }))
        }),
      )

  type Decision = Schema.Schema.Type<typeof DecideBankRepeatsInput>

  const chosenLines = ({ tenantId, lineId, statementId }: Decision) =>
    and(
      eq(bankStatementLines.tenantId, tenantId),
      lineId === undefined
        ? eq(bankStatementLines.statementId, statementId!)
        : eq(bankStatementLines.id, lineId),
    )

  /** The bank account of the chosen line or statement. */
  const accountOf = (decision: Decision) =>
    Effect.gen(function* () {
      const { tenantId, lineId, statementId } = decision

      const [scope] = yield* database.query(
        (db) =>
          db
            .select({
              tenantId: bankStatements.tenantId,
              legalEntityId: bankStatements.legalEntityId,
              bankAccountId: bankStatements.bankAccountId,
            })
            .from(bankStatements)
            // A statement with only balances has no line, and nothing to decide.
            .leftJoin(bankStatementLines, statementOfLine)
            .where(
              lineId === undefined
                ? and(eq(bankStatements.tenantId, tenantId), eq(bankStatements.id, statementId!))
                : chosenLines(decision),
            )
            .limit(1),
        "settlement.bank_repeats.scope",
      )

      if (scope !== undefined) return scope

      return yield* Effect.fail(
        lineId === undefined
          ? new BankStatementNotFound({ tenantId, statementId: statementId! })
          : new BankLineNotFound({ tenantId, lineId }),
      )
    })

  /** The chosen suspected lines, locked against a match at the same time. */
  const lockSuspected = (decision: Decision) =>
    Effect.gen(function* () {
      const { tenantId, lineId } = decision

      const locked = yield* database.query(
        (db) =>
          db
            .select({ id: bankStatementLines.id })
            .from(bankStatementLines)
            .innerJoin(bankLineRepeats, repeatOfLine)
            .where(chosenLines(decision))
            .orderBy(asc(bankStatementLines.id))
            .for("update", { of: bankStatementLines }),
        "settlement.bank_repeats.lock",
      )

      if (lineId !== undefined && locked.length === 0)
        return yield* Effect.fail(
          new BankLineRepeatConflict({ tenantId, lineId, reason: "not_suspected" }),
        )

      return locked.map(({ id }) => id)
    })

  /** What was decided about the locked lines so far, read after the lock. */
  const decidedSoFar = (tenantId: string, lineIds: ReadonlyArray<string>) =>
    database.query(
      (db) =>
        db
          .select({
            lineId: bankStatementLines.id,
            decision: lastDecision,
            lastNumber: max(bankLineRepeatDecisions.decisionNumber),
          })
          .from(bankStatementLines)
          .leftJoin(
            bankLineRepeatDecisions,
            and(
              eq(bankLineRepeatDecisions.tenantId, bankStatementLines.tenantId),
              eq(bankLineRepeatDecisions.lineId, bankStatementLines.id),
            ),
          )
          .where(
            and(
              eq(bankStatementLines.tenantId, tenantId),
              inArray(bankStatementLines.id, [...lineIds]),
            ),
          )
          .groupBy(bankStatementLines.tenantId, bankStatementLines.id)
          .orderBy(asc(bankStatementLines.id)),
      "settlement.bank_repeats.decided",
    )

  const requireUnmatched = (tenantId: string, lineIds: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const [matched] = yield* database.query(
        (db) =>
          db
            .select({ lineId: bankLineMatches.lineId })
            .from(bankLineMatches)
            .where(
              and(
                eq(bankLineMatches.tenantId, tenantId),
                inArray(bankLineMatches.lineId, [...lineIds]),
                isNull(bankLineMatches.reversedAt),
              ),
            )
            .limit(1),
        "settlement.bank_repeats.matched",
      )

      if (matched !== undefined)
        return yield* Effect.fail(
          new BankLineRepeatConflict({ tenantId, lineId: matched.lineId, reason: "matched" }),
        )
    })

  const decideBankRepeats = Effect.fn("SettlementService.decideBankRepeats")(function* (
    input: Schema.Codec.Encoded<typeof DecideBankRepeatsInput>,
  ) {
    const { decoded, require } = yield* reachingCommand(authorization)(
      DecideBankRepeatsInput,
      SettlementCapabilities.bankStatementReconcile,
    )(input)

    const { tenantId } = decoded
    const repeated = decoded.decision === "repeated"

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const scope = yield* accountOf(decoded)
        yield* require(scope.legalEntityId)

        yield* database.transaction(
          (tx) => lockBankAccount(tx, scope),
          "settlement.bank_account.lock",
        )

        const lineIds = yield* lockSuspected(decoded)

        if (lineIds.length === 0) return { lines: [] }

        const current = yield* decidedSoFar(tenantId, lineIds)

        // A whole statement decides what is still open; one named line can also change its decision.
        const open = current.filter(({ decision }) =>
          decoded.lineId === undefined ? decision === null : decision !== repeated,
        )

        if (open.length > 0) {
          const openIds = open.map(({ lineId }) => lineId)

          if (repeated) yield* requireUnmatched(tenantId, openIds)

          yield* database.query(
            (db) =>
              db.insert(bankLineRepeatDecisions).values(
                open.map(({ lineId, lastNumber }) => ({
                  tenantId,
                  lineId,
                  decisionNumber: (lastNumber ?? 0) + 1,
                  repeated,
                  decidedBy: decoded.principal.userAccountId,
                })),
              ),
            "settlement.bank_repeats.decide",
          )
        }

        const answered = decoded.lineId === undefined ? open : current

        return { lines: answered.map(({ lineId }) => ({ lineId, status: decoded.decision })) }
      }),
      "settlement.bank_repeats.atomic",
    )
  })

  const listBankRepeats = Effect.fn("SettlementService.listBankRepeats")(function* (
    input: Schema.Codec.Encoded<typeof BankRepeatsInput>,
  ) {
    const decoded = yield* legalEntityCommand(authorization)(
      BankRepeatsInput,
      SettlementCapabilities.reportRead,
    )(input)

    const earlierLines = alias(bankStatementLines, "earlier_lines")
    const earlierStatements = alias(bankStatements, "earlier_statements")

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            lineId: bankStatementLines.id,
            statementId: bankStatementLines.statementId,
            sourceName: bankStatements.sourceName,
            lineNumber: bankStatementLines.lineNumber,
            bookingDate: bankStatementLines.bookingDate,
            description: bankStatementLines.description,
            reference: bankStatementLines.reference,
            amount: bankStatementLines.amount,
            decision: lastDecision,
            earlier: {
              lineId: earlierLines.id,
              sourceName: earlierStatements.sourceName,
              lineNumber: earlierLines.lineNumber,
              description: earlierLines.description,
              reference: earlierLines.reference,
            },
          })
          .from(bankStatementLines)
          .innerJoin(bankStatements, statementOfLine)
          .innerJoin(bankLineRepeats, repeatOfLine)
          .innerJoin(
            earlierLines,
            and(
              eq(earlierLines.tenantId, bankLineRepeats.tenantId),
              eq(earlierLines.id, bankLineRepeats.earlierLineId),
            ),
          )
          .innerJoin(
            earlierStatements,
            and(
              eq(earlierStatements.tenantId, earlierLines.tenantId),
              eq(earlierStatements.id, earlierLines.statementId),
            ),
          )
          .where(
            and(
              ofAccount(decoded),
              statusFilter[decoded.status ?? "suspected"],
              decoded.afterLineId === undefined
                ? undefined
                : gt(bankStatementLines.id, decoded.afterLineId),
            ),
          )
          .orderBy(asc(bankStatementLines.id))
          .limit(decoded.limit ?? 100),
      "settlement.bank_repeats.list",
    )

    return rows.map(({ decision, ...row }) => ({
      ...row,
      amount: formatSignedMinor(requireSignedMajorToMinor(row.amount, 2), 2),
      status: statusOf(decision),
    }))
  })

  return { countSuspected, requireNewLine, decideBankRepeats, listBankRepeats }
}
