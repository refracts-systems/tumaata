import { and, asc, eq, exists, ilike, inArray } from "drizzle-orm"
import * as Effect from "effect/Effect"

import { parties, partyRelationships } from "../../../../db/schema/party.ts"
import { Database } from "../../../../framework/foundation/mod.ts"
import type {
  CustomFieldScopeType,
  ReferenceTarget,
} from "../../../../framework/modules/custom-fields/mod.ts"
import { PartyCapabilities } from "./capabilities.ts"

/**
 * Parties as the target of custom fields (ADR-0176). A party is active when it has an active
 * relationship in the legal entity of the referencing document, or in any when it has none.
 */
export const partyReferenceTarget = Effect.map(Database, (database): ReferenceTarget => {
  const related = (
    db: Parameters<Parameters<typeof database.query>[0]>[0],
    scope: CustomFieldScopeType,
  ) =>
    exists(
      db
        .select({ id: partyRelationships.id })
        .from(partyRelationships)
        .where(
          and(
            eq(partyRelationships.tenantId, parties.tenantId),
            eq(partyRelationships.partyId, parties.id),
            eq(partyRelationships.active, true),
            scope.legalEntityId === null
              ? undefined
              : eq(partyRelationships.legalEntityId, scope.legalEntityId),
          ),
        ),
    )

  return {
    documentType: "party.party",
    read: PartyCapabilities.partyRead,
    resolve: (tenantId, ids, scope) =>
      database.query(
        (db) =>
          db
            .select({
              id: parties.id,
              label: parties.name,
              active: related(db, scope).mapWith(Boolean),
            })
            .from(parties)
            .where(and(eq(parties.tenantId, tenantId), inArray(parties.id, [...ids]))),
        "party.reference.resolve",
      ),
    search: (tenantId, text, scope, limit) =>
      database
        .query(
          (db) =>
            db
              .select({ id: parties.id, label: parties.name })
              .from(parties)
              .where(
                and(
                  eq(parties.tenantId, tenantId),
                  ilike(parties.name, `%${escapeLike(text)}%`),
                  related(db, scope),
                ),
              )
              .orderBy(asc(parties.name), asc(parties.id))
              .limit(limit),
          "party.reference.search",
        )
        .pipe(Effect.map((rows) => rows.map((row) => ({ ...row, active: true })))),
  }
})

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (match) => `\\${match}`)
