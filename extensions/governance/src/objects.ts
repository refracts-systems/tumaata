import { and, desc, eq, inArray, type SQL } from "drizzle-orm"
import * as Effect from "effect/Effect"

import {
  contributeObjects,
  type ObjectEntry,
  type ObjectScope,
} from "../../../erp/modules/documents/mod.ts"
import { Database, wordsMatch } from "../../../framework/foundation/mod.ts"
import { AuthorizationService } from "../../../framework/modules/authorization/mod.ts"
import { decisionRecords, decisionSearchText } from "../db/schema.ts"
import { GovernanceCapabilities } from "./capabilities.ts"

/**
 * Shows decisions in the search and in lists (ADR-0314), with what `listDecisions` shows. Restricted
 * notes are no kind of thing here: only the people on a note's list may know of it.
 */
export const DecisionObjectsLive = contributeObjects(
  Effect.gen(function* () {
    const authorization = yield* AuthorizationService
    const database = yield* Database

    const read = Effect.fnUntraced(function* (
      { principal, tenantId }: ObjectScope,
      limit: number,
      ...conditions: ReadonlyArray<SQL | undefined>
    ) {
      yield* authorization.authorize({
        principal,
        tenantId,
        capability: GovernanceCapabilities.decisionRead,
      })

      const rows = yield* database.query(
        (db) =>
          db
            .select()
            .from(decisionRecords)
            .where(and(eq(decisionRecords.tenantId, tenantId), ...conditions))
            .orderBy(desc(decisionRecords.requestedAt), desc(decisionRecords.id))
            .limit(limit),
        "governance.decision.objects",
      )

      return rows.map((row): ObjectEntry => ({
        id: row.id,
        number: row.number,
        name: row.title,
        state: row.status,
        legalEntityId: row.legalEntityId,
        partyId: null,
        date: row.requestedAt.toISOString().slice(0, 10),
      }))
    })

    return [
      {
        type: "governance.decision",
        find: (scope, ids) => read(scope, ids.length, inArray(decisionRecords.id, [...ids])),
        search: ({ legalEntityId, ...scope }, { text, limit }) =>
          read(
            scope,
            limit,
            eq(decisionRecords.legalEntityId, legalEntityId),
            wordsMatch(decisionSearchText(decisionRecords), text),
          ),
      },
    ]
  }),
)
