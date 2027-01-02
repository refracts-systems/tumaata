import { and, eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import { tickets } from "../db/schema.ts"
import {
  type DatabaseService,
  type DatabaseFailure,
  isDatabaseConstraint,
} from "../../../framework/foundation/mod.ts"
import { applicationOf } from "../../../framework/modules/authorization/mod.ts"
import type { CreateTicketInput, Ticket } from "./contract.ts"
import { TicketSourceRefused } from "./errors.ts"
import type { TicketRow } from "./history.ts"

/** Which application made a ticket, and of what (ADR-0317). */
export const sourceOf = ({ sourceApplicationId, sourceReference }: TicketRow): Ticket["source"] =>
  sourceApplicationId === null
    ? null
    : { applicationId: sourceApplicationId, reference: sourceReference }

/** One letter of an application gives one ticket, however often it is asked for (`HD-SRC-1`). */
export const makeTicketSources = (database: DatabaseService) => ({
  find: Effect.fnUntraced(function* ({
    principal,
    tenantId,
    sourceReference,
  }: Schema.Schema.Type<typeof CreateTicketInput>) {
    if (sourceReference === undefined) return undefined

    const applicationId = applicationOf(principal)

    if (applicationId === undefined) {
      return yield* Effect.fail(new TicketSourceRefused({ tenantId, reason: "not_an_application" }))
    }

    const [row] = yield* database.query(
      (db) =>
        db
          .select()
          .from(tickets)
          .where(
            and(
              eq(tickets.tenantId, tenantId),
              eq(tickets.sourceApplicationId, applicationId),
              eq(tickets.sourceReference, sourceReference),
            ),
          ),
      "helpdesk.ticket.of_source",
    )

    return row
  }),
  isTaken: (error: { readonly _tag: string }): error is DatabaseFailure =>
    isDatabaseConstraint(error, "tickets_source_key"),
})
