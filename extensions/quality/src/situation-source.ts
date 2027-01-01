import { and, eq, isNull, max } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { contributeSituations, type Finding } from "../../../erp/modules/situations/mod.ts"
import { Database, Uuid } from "../../../framework/foundation/mod.ts"
import { Principal } from "../../../framework/modules/auth/mod.ts"
import {
  AuthorizationService,
  legalEntityCommand,
} from "../../../framework/modules/authorization/mod.ts"
import { recallContacts, recalls } from "../db/schema.ts"
import { QualityCapabilities } from "./capabilities.ts"

/** A recall that nobody worked on for a week is medium, and high after two (ADR-0233). */
const quietRecallSeverity = (days: number): Finding["severity"] | undefined => {
  if (days >= 14) return "high"

  return days >= 7 ? "medium" : undefined
}

const ScopeInput = Schema.Struct({ principal: Principal, tenantId: Uuid, legalEntityId: Uuid })

/** Tells of an open recall for which nobody recorded a contact with a customer lately (ADR-0233). */
export const RecallSituationSourceLive = contributeSituations(
  Effect.gen(function* () {
    const authorized = legalEntityCommand(yield* AuthorizationService)
    const database = yield* Database

    return [
      {
        type: "recall_quiet",
        read: Effect.fnUntraced(function* (scope, at) {
          const { tenantId, legalEntityId } = yield* authorized(
            ScopeInput,
            QualityCapabilities.recallRead,
          )(scope)

          const open = yield* database.query(
            (db) =>
              db
                .select({
                  id: recalls.id,
                  openedAt: recalls.openedAt,
                  spokenAt: max(recallContacts.recordedAt),
                })
                .from(recalls)
                .leftJoin(
                  recallContacts,
                  and(
                    eq(recallContacts.tenantId, recalls.tenantId),
                    eq(recallContacts.recallId, recalls.id),
                  ),
                )
                .where(
                  and(
                    eq(recalls.tenantId, tenantId),
                    eq(recalls.legalEntityId, legalEntityId),
                    isNull(recalls.closedAt),
                  ),
                )
                .groupBy(recalls.id),
            "quality.recall.quiet",
          )

          return new Map(
            open.flatMap(({ id, openedAt, spokenAt }): ReadonlyArray<[string, Finding]> => {
              const quiet = at.getTime() - (spokenAt ?? openedAt).getTime()
              const severity = quietRecallSeverity(Math.floor(quiet / 86_400_000))

              return severity === undefined
                ? []
                : [
                    [
                      id,
                      {
                        subjectType: "quality.recall",
                        severity,
                        notify: QualityCapabilities.recallContact,
                      },
                    ],
                  ]
            }),
          )
        }),
      },
    ]
  }),
)
