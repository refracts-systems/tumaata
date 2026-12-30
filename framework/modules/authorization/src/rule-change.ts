import { sql } from "drizzle-orm"
import * as Effect from "effect/Effect"

import { ruleChanges } from "../../../../db/schema/authorization.ts"
import { canonicalize, type DatabaseService } from "../../../foundation/mod.ts"
import type { RuleChangeNote } from "./rule-history-contract.ts"

type RuleOfTenant = {
  readonly tenantId: string
  readonly changedBy: string
  readonly rule: string
  readonly subject?: string
  readonly legalEntityId?: string
  readonly note: RuleChangeNote
}

/** Keeps what a rule was, what it is now, and why, in the transaction that changes it. */
export const recordRuleChange = (
  database: DatabaseService,
  { tenantId, changedBy, rule, subject, legalEntityId, note }: RuleOfTenant,
  values: { readonly before: unknown; readonly after: unknown },
) => {
  const before = canonicalize(values.before)
  const after = canonicalize(values.after)

  return JSON.stringify(before) === JSON.stringify(after)
    ? Effect.void
    : database.query(
        (db) =>
          db.insert(ruleChanges).values({
            tenantId,
            rule,
            subject: subject ?? null,
            legalEntityId: legalEntityId ?? null,
            before,
            after,
            reason: note.reason,
            reference: note.reference ?? null,
            changedBy,
          }),
        "authorization.rule_change.record",
      )
}

type Change<Value, Written, ReadError, ReadContext, WriteError, WriteContext> = RuleOfTenant & {
  /** What counts now; it runs before and after the write. */
  readonly read: Effect.Effect<Value, ReadError, ReadContext>
  readonly write: Effect.Effect<Written, WriteError, WriteContext>
}

/**
 * Changes a rule together with why (ADR-0277): both are kept, or neither. Changes of one rule wait for
 * each other, so what a change names as before is what the one before it left. Writing what already
 * counts keeps nothing.
 */
export const changeRule = <Value, Written, ReadError, ReadContext, WriteError, WriteContext>(
  database: DatabaseService,
  change: Change<Value, Written, ReadError, ReadContext, WriteError, WriteContext>,
) => {
  const { tenantId, rule, subject = null, legalEntityId = null, read, write } = change
  const key = JSON.stringify(["authorization.rule_change", tenantId, rule, subject, legalEntityId])

  return database.withTransaction(
    Effect.gen(function* () {
      yield* database.query(
        (db) => db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`),
        "authorization.rule_change.lock",
      )

      const before = yield* read
      const written = yield* write
      yield* recordRuleChange(database, change, { before, after: yield* read })

      return written
    }),
    "authorization.rule_change.atomic",
  )
}
