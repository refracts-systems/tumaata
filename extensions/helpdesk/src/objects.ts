import { and, desc, eq, inArray, or, type SQL } from "drizzle-orm"
import * as Effect from "effect/Effect"

import {
  contributeObjects,
  type ObjectEntry,
  type ObjectScope,
  type ObjectSource,
} from "../../../erp/modules/documents/mod.ts"
import { Database, wordsMatch } from "../../../framework/foundation/mod.ts"
import { AuthorizationService } from "../../../framework/modules/authorization/mod.ts"
import { serviceAgreements, tickets, ticketSearchText } from "../db/schema.ts"
import { HelpdeskCapabilities } from "./capabilities.ts"

const makeTicketObjects = Effect.gen(function* () {
  const authorization = yield* AuthorizationService
  const database = yield* Database

  const reachOf = ({ principal, tenantId }: ObjectScope) =>
    authorization.legalEntityReach({
      principal,
      tenantId,
      capability: HelpdeskCapabilities.ticketRead,
    })

  /**
   * A requester and an assignee see their own ticket without the right, as in `getTicket`. An application
   * that acts for them does not (ADR-0316).
   */
  const visible = Effect.fnUntraced(function* (scope: ObjectScope) {
    const reach = yield* reachOf(scope).pipe(
      Effect.catchTag("AuthorizationDenied", () => Effect.succeed<ReadonlyArray<string>>([])),
    )

    if (reach === "tenant") return undefined

    const { userAccountId: me, applicationId } = scope.principal
    const reached = inArray(tickets.legalEntityId, [...reach])

    return applicationId === undefined
      ? or(eq(tickets.requester, me), eq(tickets.assignee, me), reached)
      : reached
  })

  const read = Effect.fnUntraced(function* (
    scope: ObjectScope,
    limit: number,
    ...conditions: ReadonlyArray<SQL | undefined>
  ) {
    const mine = yield* visible(scope)

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(tickets)
          .where(and(eq(tickets.tenantId, scope.tenantId), mine, ...conditions))
          .orderBy(desc(tickets.createdAt), desc(tickets.id))
          .limit(limit),
      "helpdesk.ticket.objects",
    )

    return rows.map((row) => ({
      id: row.id,
      number: row.number,
      name: row.title,
      state: row.status,
      legalEntityId: row.legalEntityId,
      partyId: row.customerId,
      date: row.createdAt.toISOString().slice(0, 10),
      documentId: row.subjectId,
    }))
  })

  const ticketSource: ObjectSource = {
    type: "helpdesk.ticket",
    find: (scope, ids) => read(scope, ids.length, inArray(tickets.id, [...ids])),
    search: ({ legalEntityId, ...scope }, { text, limit }) =>
      read(
        scope,
        limit,
        eq(tickets.legalEntityId, legalEntityId),
        wordsMatch(ticketSearchText(tickets), text),
      ),
    about: (scope, { documentIds, limit }) =>
      read(scope, limit, inArray(tickets.subjectId, [...documentIds])).pipe(
        Effect.map((rows) =>
          rows.flatMap(({ documentId, ...row }) =>
            documentId === null ? [] : [{ ...row, documentId }],
          ),
        ),
      ),
  }

  /** Found by reference only: a service agreement has no number, and its customer finds it. */
  const agreementSource: ObjectSource = {
    type: "helpdesk.service_agreement",
    find: Effect.fnUntraced(function* (scope, ids) {
      const reach = yield* reachOf(scope)

      const rows = yield* database.query(
        (db) =>
          db
            .select()
            .from(serviceAgreements)
            .where(
              and(
                eq(serviceAgreements.tenantId, scope.tenantId),
                inArray(serviceAgreements.id, [...ids]),
                reach === "tenant"
                  ? undefined
                  : inArray(serviceAgreements.legalEntityId, [...reach]),
              ),
            ),
        "helpdesk.service_agreement.objects",
      )

      return rows.map((row): ObjectEntry => ({
        id: row.id,
        number: null,
        name: row.reference,
        state: row.endedBy === null ? "signed" : "ended",
        legalEntityId: row.legalEntityId,
        partyId: row.customerId,
        date: row.startsOn,
      }))
    }),
  }

  return [ticketSource, agreementSource]
})

/** Shows tickets beside the documents they are about, in the search, and in lists (ADR-0314). */
export const TicketObjectsLive = contributeObjects(makeTicketObjects)
