import { and, asc, desc, eq, inArray, or } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { shiftHandovers, shiftHandoverTickets, tickets } from "../db/schema.ts"
import { type DatabaseService, isDatabaseConstraint } from "../../../framework/foundation/mod.ts"
import {
  type AuthorizationService,
  reachingCommand,
} from "../../../framework/modules/authorization/mod.ts"
import { HelpdeskCapabilities } from "./capabilities.ts"
import {
  CreateHandoverInput,
  type Handover,
  HandoverInput,
  ListHandoversInput,
  ReturnHandoverInput,
} from "./contract.ts"
import {
  HandoverAlreadyDecided,
  HandoverNotFound,
  HandoverRecipientRefused,
  HandoverTicketRefused,
} from "./errors.ts"
import type { TicketHistory } from "./history.ts"

type HandoverRow = typeof shiftHandovers.$inferSelect

type ItemRow = typeof shiftHandoverTickets.$inferSelect

const unresolved = ["open", "in_progress", "waiting"] as const

const toHandover = (row: HandoverRow, items: ReadonlyArray<ItemRow>): Handover => ({
  id: row.id,
  tenantId: row.tenantId,
  sender: row.sender,
  recipient: row.recipient,
  status: row.status,
  reason: row.reason,
  sentAt: row.sentAt.toISOString(),
  decidedAt: row.decidedAt?.toISOString() ?? null,
  tickets: items.flatMap(({ handoverId, ticketId, note }) =>
    handoverId === row.id ? [{ ticketId, note }] : [],
  ),
})

/** A shift hands named tickets to one person, who accepts or returns them (ADR-0190 decision 4). */
export const makeHandovers = (
  database: DatabaseService,
  authorization: AuthorizationService,
  { databaseNow, record }: TicketHistory,
) => {
  const withTickets = Effect.fnUntraced(function* (rows: ReadonlyArray<HandoverRow>) {
    if (rows.length === 0) return []

    const items = yield* database.query(
      (db) =>
        db
          .select()
          .from(shiftHandoverTickets)
          .where(
            and(
              eq(shiftHandoverTickets.tenantId, rows[0]!.tenantId),
              inArray(
                shiftHandoverTickets.handoverId,
                rows.map((row) => row.id),
              ),
            ),
          )
          .orderBy(asc(shiftHandoverTickets.ticketId)),
      "helpdesk.handover.tickets",
    )

    return rows.map((row) => toHandover(row, items))
  })

  const createHandover = Effect.fn("HelpdeskService.createHandover")(function* (
    input: Schema.Codec.Encoded<typeof CreateHandoverInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(CreateHandoverInput)(input)
    const { principal, tenantId, recipient } = decoded
    const sender = principal.userAccountId

    const refuseRecipient = Effect.fail(new HandoverRecipientRefused({ tenantId, recipient }))

    if (recipient === sender) return yield* refuseRecipient

    const notes = new Map(decoded.tickets.map(({ ticketId, note }) => [ticketId, note]))
    const ticketIds = [...notes.keys()].toSorted()

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const held = yield* database.query(
          (db) =>
            db
              .select({ id: tickets.id, legalEntityId: tickets.legalEntityId })
              .from(tickets)
              .where(
                and(
                  eq(tickets.tenantId, tenantId),
                  inArray(tickets.id, ticketIds),
                  eq(tickets.assignee, sender),
                  inArray(tickets.status, [...unresolved]),
                ),
              )
              .orderBy(asc(tickets.id))
              .for("update"),
          "helpdesk.handover.lock_tickets",
        )

        const mine = new Set(held.map(({ id }) => id))
        const refused = ticketIds.filter((id) => !mine.has(id))

        // Another person's ticket, a missing one, and a resolved one give the same answer.
        if (refused.length > 0) {
          return yield* Effect.fail(new HandoverTicketRefused({ tenantId, ticketIds: refused }))
        }

        // The recipient has to be able to work every ticket, each in its own legal entity.
        for (const legalEntityId of new Set(held.map((ticket) => ticket.legalEntityId))) {
          const agents = yield* authorization.listCapabilityHolders({
            tenantId,
            legalEntityId,
            capability: HelpdeskCapabilities.ticketResolve,
          })

          if (!agents.includes(recipient)) return yield* refuseRecipient
        }

        const sentAt = yield* databaseNow

        const [row] = yield* database.query(
          (db) =>
            db.insert(shiftHandovers).values({ tenantId, sender, recipient, sentAt }).returning(),
          "helpdesk.handover.create",
        )

        yield* database
          .query(
            (db) =>
              db.insert(shiftHandoverTickets).values(
                ticketIds.map((ticketId) => ({
                  tenantId,
                  handoverId: row!.id,
                  ticketId,
                  note: notes.get(ticketId)!,
                })),
              ),
            "helpdesk.handover.create_tickets",
          )
          .pipe(
            Effect.mapError((error) =>
              isDatabaseConstraint(error, "shift_handover_tickets_open_key")
                ? new HandoverTicketRefused({ tenantId, ticketIds })
                : error,
            ),
          )

        return (yield* withTickets([row!]))[0]!
      }),
      "helpdesk.handover.create.atomic",
    )
  })

  /** Locks a waiting handover for its recipient, and closes it with the given answer. */
  const answer = Effect.fnUntraced(function* (
    { principal, tenantId, handoverId }: Schema.Schema.Type<typeof HandoverInput>,
    status: "accepted" | "returned",
    reason: string | null,
    decidedAt: Date,
  ) {
    const [row] = yield* database.query(
      (db) =>
        db
          .select()
          .from(shiftHandovers)
          .where(
            and(
              eq(shiftHandovers.tenantId, tenantId),
              eq(shiftHandovers.id, handoverId),
              eq(shiftHandovers.recipient, principal.userAccountId),
            ),
          )
          .for("update"),
      "helpdesk.handover.lock",
    )

    if (row === undefined) return yield* Effect.fail(new HandoverNotFound({ tenantId, handoverId }))

    if (row.status !== "sent") {
      return yield* Effect.fail(
        new HandoverAlreadyDecided({ tenantId, handoverId, status: row.status }),
      )
    }

    const [updated] = yield* database.query(
      (db) =>
        db
          .update(shiftHandovers)
          .set({ status, reason, decidedAt })
          .where(eq(shiftHandovers.id, handoverId))
          .returning(),
      "helpdesk.handover.decide",
    )

    yield* database.query(
      (db) =>
        db
          .update(shiftHandoverTickets)
          .set({ waiting: false })
          .where(eq(shiftHandoverTickets.handoverId, handoverId)),
      "helpdesk.handover.release_tickets",
    )

    return (yield* withTickets([updated!]))[0]!
  })

  const acceptHandover = Effect.fn("HelpdeskService.acceptHandover")(function* (
    input: Schema.Codec.Encoded<typeof HandoverInput>,
  ) {
    // The recipient may have lost the right, or a legal entity, since the handover was sent.
    const { decoded, within } = yield* reachingCommand(authorization)(
      HandoverInput,
      HelpdeskCapabilities.ticketResolve,
    )(input)

    const { principal, tenantId } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const now = yield* databaseNow
        const handover = yield* answer(decoded, "accepted", null, now)

        // A ticket that was resolved, raised, or given to someone else meanwhile stays as it is.
        const moved = yield* database.query(
          (db) =>
            db
              .update(tickets)
              .set({ assignee: handover.recipient, updatedAt: now })
              .where(
                and(
                  eq(tickets.tenantId, tenantId),
                  inArray(
                    tickets.id,
                    handover.tickets.map(({ ticketId }) => ticketId),
                  ),
                  eq(tickets.assignee, handover.sender),
                  within(tickets.legalEntityId),
                  inArray(tickets.status, [...unresolved]),
                ),
              )
              .returning(),
          "helpdesk.handover.take_tickets",
        )

        const notes = new Map(handover.tickets.map(({ ticketId, note }) => [ticketId, note]))

        yield* Effect.forEach(
          moved,
          (ticket) =>
            record(
              [ticket],
              {
                kind: "handed_over",
                actor: principal.userAccountId,
                note: notes.get(ticket.id)!,
              },
              now,
            ),
          { discard: true },
        )

        return handover
      }),
      "helpdesk.handover.accept.atomic",
    )
  })

  const returnHandover = Effect.fn("HelpdeskService.returnHandover")(function* (
    input: Schema.Codec.Encoded<typeof ReturnHandoverInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ReturnHandoverInput)(input)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        return yield* answer(decoded, "returned", decoded.reason, yield* databaseNow)
      }),
      "helpdesk.handover.return.atomic",
    )
  })

  const listHandovers = Effect.fn("HelpdeskService.listHandovers")(function* (
    input: Schema.Codec.Encoded<typeof ListHandoversInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ListHandoversInput)(input)
    const me = decoded.principal.userAccountId

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(shiftHandovers)
          .where(
            and(
              eq(shiftHandovers.tenantId, decoded.tenantId),
              or(eq(shiftHandovers.sender, me), eq(shiftHandovers.recipient, me)),
              decoded.status === undefined ? undefined : eq(shiftHandovers.status, decoded.status),
            ),
          )
          .orderBy(desc(shiftHandovers.sentAt), desc(shiftHandovers.id))
          .limit(decoded.limit ?? 50),
      "helpdesk.handover.list",
    )

    return yield* withTickets(rows)
  })

  return { createHandover, acceptHandover, returnHandover, listHandovers }
}
