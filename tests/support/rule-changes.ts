import * as Effect from "effect/Effect"
import type { Sql } from "postgres"

/** What the kept changes of one kind of rule were about, the first one first (ADR-0277). */
export const ruleChangesOf = (client: Sql, rule: string) =>
  Effect.promise(
    () =>
      client`select subject, legal_entity_id, before, after, reason
             from "authorization".rule_changes where rule = ${rule} order by id`,
  ).pipe(
    Effect.map((rows) =>
      rows.map((row) => ({
        subject: row["subject"],
        legalEntityId: row["legal_entity_id"],
        before: row["before"],
        after: row["after"],
        reason: row["reason"],
      })),
    ),
  )
