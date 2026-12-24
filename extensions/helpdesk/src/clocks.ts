import { and, asc, eq, gte, inArray, isNull, lt, or } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { clockSegments, serviceTargets, ticketClocks, tickets } from "../db/schema.ts"
import type { DatabaseService } from "../../../framework/foundation/mod.ts"
import { type WorkingCalendar, ServiceHours } from "../../../erp/modules/situations/mod.ts"
import {
  type Clock,
  dueOf,
  finished,
  measure,
  paused,
  resumed,
  retargeted,
  started,
} from "./clock.ts"
import { agreedPromise } from "./agreed-promise.ts"
import { type ClockMetric, slaWorkingDays, type TicketClock } from "./contract.ts"
import type { TicketRow } from "./history.ts"

type StoredClock = Clock &
  Pick<typeof ticketClocks.$inferSelect, "id" | "metric" | "cycle" | "targetSource" | "agreementId">

const decodeHours = Schema.decodeUnknownEffect(ServiceHours)

/** Stored clocks with their segments and the hours each started with. */
const withSegments = Effect.fnUntraced(function* (
  database: DatabaseService,
  tenantId: string,
  rows: ReadonlyArray<typeof ticketClocks.$inferSelect>,
) {
  if (rows.length === 0) return []

  const segments = Map.groupBy(
    yield* database.query(
      (db) =>
        db
          .select()
          .from(clockSegments)
          .where(
            and(
              eq(clockSegments.tenantId, tenantId),
              inArray(
                clockSegments.clockId,
                rows.map(({ id }) => id),
              ),
            ),
          )
          .orderBy(asc(clockSegments.position)),
      "helpdesk.clock.segments",
    ),
    ({ clockId }) => clockId,
  )

  return yield* Effect.forEach(rows, (row) =>
    decodeHours(row.hours).pipe(
      Effect.map((hours): StoredClock => ({
        ...row,
        hours,
        segments: segments.get(row.id) ?? [],
      })),
    ),
  )
})

/** How much of its promise each unfinished clock of one kind has used, in one legal entity. */
export const runningClocks = Effect.fnUntraced(function* (
  database: DatabaseService,
  { tenantId, legalEntityId }: { readonly tenantId: string; readonly legalEntityId: string },
  metric: ClockMetric,
  at: Date,
) {
  const found = yield* database.query(
    (db) =>
      db
        .select({ clock: ticketClocks, assignee: tickets.assignee })
        .from(ticketClocks)
        .innerJoin(
          tickets,
          and(eq(tickets.tenantId, ticketClocks.tenantId), eq(tickets.id, ticketClocks.ticketId)),
        )
        .where(
          and(
            eq(ticketClocks.tenantId, tenantId),
            eq(tickets.legalEntityId, legalEntityId),
            eq(ticketClocks.metric, metric),
            isNull(ticketClocks.finishedAt),
          ),
        ),
    "helpdesk.clock.running",
  )

  const clocks = yield* withSegments(
    database,
    tenantId,
    found.map(({ clock }) => clock),
  )

  return clocks.map((clock, index) => ({
    ticketId: found[index]!.clock.ticketId,
    assignee: found[index]!.assignee,
    usedPercent: measure(clock, at).usedPercent,
  }))
})

/** The clocks that ended in a period, and whether each kept its promise. */
export const endedClocks = Effect.fnUntraced(function* (
  database: DatabaseService,
  scope: {
    readonly tenantId: string
    readonly legalEntityId: string
    readonly customerId: string | undefined
  },
  from: Date,
  before: Date,
) {
  const { tenantId, legalEntityId, customerId } = scope

  const found = yield* database.query(
    (db) =>
      db
        .select({ clock: ticketClocks, priority: tickets.priority })
        .from(ticketClocks)
        .innerJoin(
          tickets,
          and(eq(tickets.tenantId, ticketClocks.tenantId), eq(tickets.id, ticketClocks.ticketId)),
        )
        .where(
          and(
            eq(ticketClocks.tenantId, tenantId),
            gte(ticketClocks.finishedAt, from),
            lt(ticketClocks.finishedAt, before),
            eq(tickets.legalEntityId, legalEntityId),
            customerId === undefined ? undefined : eq(tickets.customerId, customerId),
          ),
        ),
    "helpdesk.clock.ended",
  )

  const clocks = yield* withSegments(
    database,
    tenantId,
    found.map(({ clock }) => clock),
  )

  return clocks.map((clock, index) => ({
    metric: clock.metric,
    priority: found[index]!.priority,
    promised: clock.targetMinutes !== null,
    breached: measure(clock, before).breachedAt !== null,
  }))
})

/** The clocks of tickets as they are stored; every change happens under the ticket's lock. */
export const makeTicketClocks = (database: DatabaseService, calendar: WorkingCalendar) => {
  const load = (tenantId: string, ticketId: string) =>
    database
      .query(
        (db) =>
          db
            .select()
            .from(ticketClocks)
            .where(and(eq(ticketClocks.tenantId, tenantId), eq(ticketClocks.ticketId, ticketId)))
            .orderBy(asc(ticketClocks.cycle), asc(ticketClocks.metric)),
        "helpdesk.clock.list",
      )
      .pipe(Effect.flatMap((rows) => withSegments(database, tenantId, rows)))

  /** Writes what an operation changed: the clock, the end of its last segment, and new segments. */
  const save = Effect.fnUntraced(function* (tenantId: string, clock: StoredClock) {
    const { id: clockId, targetMinutes, targetSince, finishedAt, breachedAt } = clock

    yield* database.query(
      (db) =>
        db
          .update(ticketClocks)
          .set({
            targetMinutes,
            targetSource: clock.targetSource,
            agreementId: clock.agreementId,
            targetSince,
            finishedAt,
            breachedAt,
          })
          .where(and(eq(ticketClocks.tenantId, tenantId), eq(ticketClocks.id, clockId))),
      "helpdesk.clock.save",
    )

    // One by one and in order, so an open segment ends before the next one begins.
    yield* Effect.forEach(
      clock.segments,
      ({ mode, cause, actor, note, messageId, reviewAt, startedAt, endedAt }, position) =>
        database.query(
          (db) =>
            db
              .insert(clockSegments)
              .values({
                tenantId,
                clockId,
                position,
                mode,
                cause,
                actor,
                note,
                messageId,
                reviewAt,
                startedAt,
                endedAt,
              })
              .onConflictDoUpdate({
                target: [clockSegments.tenantId, clockSegments.clockId, clockSegments.position],
                set: { endedAt },
                setWhere: isNull(clockSegments.endedAt),
              }),
          "helpdesk.clock.segment",
        ),
      { discard: true },
    )
  })

  /**
   * The most specific promise: the customer's agreement, then the legal entity's for the category and
   * priority or for the priority, then the default. An agreement may bring hours of its own.
   */
  const promiseFor = Effect.fnUntraced(function* (
    ticket: TicketRow,
    hours: ServiceHours,
    at: Date,
  ) {
    const { tenantId, legalEntityId, category, priority } = ticket
    const agreed = yield* agreedPromise(database, ticket, hours, at)

    if (agreed !== undefined) {
      return {
        source: "agreement" as const,
        agreementId: agreed.agreementId,
        hours: agreed.hours,
        minutes: {
          first_response: agreed.target.firstResponseMinutes,
          resolution: agreed.target.resolutionMinutes,
        },
      }
    }

    const promises = yield* database.query(
      (db) =>
        db
          .select()
          .from(serviceTargets)
          .where(
            and(
              eq(serviceTargets.tenantId, tenantId),
              eq(serviceTargets.legalEntityId, legalEntityId),
              eq(serviceTargets.priority, priority),
              or(eq(serviceTargets.category, category), isNull(serviceTargets.category)),
            ),
          ),
      "helpdesk.target.find",
    )

    const own = promises.find((promise) => promise.category !== null)
    const promise = own ?? promises[0]

    if (promise === undefined) {
      return {
        source: "default" as const,
        agreementId: null,
        hours,
        minutes: {
          first_response: null,
          resolution: slaWorkingDays[priority] * hours.nominalDayMinutes,
        },
      }
    }

    return {
      source: own === undefined ? ("priority" as const) : ("category" as const),
      agreementId: null,
      hours,
      minutes: {
        first_response: promise.firstResponseMinutes,
        resolution: promise.resolutionMinutes,
      },
    }
  })

  const start = Effect.fnUntraced(function* (
    ticket: TicketRow,
    metrics: ReadonlyArray<ClockMetric>,
    cycle: number,
    actor: string,
    at: Date,
  ) {
    const { tenantId, legalEntityId } = ticket
    const entityHours = yield* calendar.hoursOf({ tenantId, legalEntityId })

    const { source, agreementId, hours, minutes } = yield* promiseFor(ticket, entityHours, at)

    const segments = started(actor, at)

    return yield* Effect.forEach(
      metrics,
      Effect.fnUntraced(function* (metric) {
        const [row] = yield* database.query(
          (db) =>
            db
              .insert(ticketClocks)
              .values({
                tenantId,
                ticketId: ticket.id,
                metric,
                cycle,
                targetMinutes: minutes[metric],
                targetSource: source,
                agreementId,
                targetSince: at,
                hours,
              })
              .returning(),
          "helpdesk.clock.start",
        )

        const clock: StoredClock = { ...row!, hours, segments }
        yield* save(tenantId, clock)

        return clock
      }),
    )
  })

  /**
   * The ticket's clocks that still run. A ticket from before there were clocks gets its resolution
   * clock now, counted from its creation; when it was first answered is not known.
   */
  const open = Effect.fnUntraced(function* (ticket: TicketRow) {
    const clocks = yield* load(ticket.tenantId, ticket.id)

    return clocks.length === 0
      ? yield* start(ticket, ["resolution"], 1, ticket.requester, ticket.createdAt)
      : clocks.filter(({ finishedAt }) => finishedAt === null)
  })

  const saveAll = (ticket: TicketRow, clocks: ReadonlyArray<StoredClock>) =>
    Effect.forEach(clocks, (clock) => save(ticket.tenantId, clock), { discard: true }).pipe(
      Effect.as(clocks),
    )

  /** Ends the open clocks of these kinds; a ticket from before there were clocks has none. */
  const end = Effect.fnUntraced(function* (
    ticket: TicketRow,
    metrics: ReadonlyArray<ClockMetric>,
    at: Date,
  ) {
    const clocks = yield* load(ticket.tenantId, ticket.id)

    yield* saveAll(
      ticket,
      clocks
        .filter(({ metric, finishedAt }) => finishedAt === null && metrics.includes(metric))
        .map((clock) => finished(clock, at)),
    )
  })

  /** Writes when the resolution is due now, which the queue sorts by, and returns the ticket. */
  const settle = Effect.fnUntraced(function* (
    ticket: TicketRow,
    clocks: ReadonlyArray<StoredClock>,
  ) {
    const clock = clocks.find(({ metric }) => metric === "resolution")
    const dueAt = clock === undefined ? undefined : dueOf(clock)

    if (dueAt === undefined || dueAt.getTime() === ticket.dueAt.getTime()) return ticket

    yield* database.query(
      (db) =>
        db
          .update(tickets)
          .set({ dueAt })
          .where(and(eq(tickets.tenantId, ticket.tenantId), eq(tickets.id, ticket.id))),
      "helpdesk.ticket.due",
    )

    return { ...ticket, dueAt }
  })

  const all: ReadonlyArray<ClockMetric> = ["first_response", "resolution"]

  return {
    /** Both clocks of a new ticket. */
    begin: (ticket: TicketRow, actor: string, at: Date) =>
      start(ticket, all, 1, actor, at).pipe(Effect.flatMap((clocks) => settle(ticket, clocks))),

    /** A new cycle of the resolution; the finished one stays as it was. */
    again: Effect.fnUntraced(function* (ticket: TicketRow, actor: string, at: Date) {
      const earlier = yield* load(ticket.tenantId, ticket.id)
      const cycle = Math.max(1, ...earlier.map((clock) => clock.cycle)) + 1

      return yield* settle(ticket, yield* start(ticket, ["resolution"], cycle, actor, at))
    }),

    /** The requester heard from an agent for the first time. */
    answered: (ticket: TicketRow, at: Date) => end(ticket, ["first_response"], at),

    /** The ticket was resolved, which answers the requester too. */
    finish: (ticket: TicketRow, at: Date) => end(ticket, all, at),

    pause: Effect.fnUntraced(function* (
      ticket: TicketRow,
      asked: Parameters<typeof paused>[1],
      at: Date,
    ) {
      const running = (yield* open(ticket)).filter(({ metric }) => metric === "resolution")

      return yield* settle(
        ticket,
        yield* saveAll(
          ticket,
          running.map((clock) => paused(clock, asked, at)),
        ),
      )
    }),

    /** Lets a clock that stands still go on; every other one is left alone. */
    resume: Effect.fnUntraced(function* (
      ticket: TicketRow,
      turn: Parameters<typeof resumed>[1],
      at: Date,
    ) {
      const still = (yield* load(ticket.tenantId, ticket.id)).filter(
        ({ finishedAt, segments }) => finishedAt === null && segments.at(-1)?.mode === "paused",
      )

      return yield* settle(
        ticket,
        yield* saveAll(
          ticket,
          still.map((clock) => resumed(clock, turn, at)),
        ),
      )
    }),

    /** The promise for the ticket's new priority; its category stays. */
    retarget: Effect.fnUntraced(function* (ticket: TicketRow, actor: string, at: Date) {
      const { tenantId, legalEntityId } = ticket
      const running = yield* open(ticket)
      const hours = yield* calendar.hoursOf({ tenantId, legalEntityId })
      // The clock keeps its hours, also when the new target comes from an agreement.
      const { source, agreementId, minutes } = yield* promiseFor(ticket, hours, at)

      return yield* settle(
        ticket,
        yield* saveAll(
          ticket,
          running.map((clock) => ({
            ...retargeted(clock, minutes[clock.metric], actor, at),
            targetSource: source,
            agreementId,
          })),
        ),
      )
    }),

    list: (tenantId: string, ticketId: string, now: Date) =>
      load(tenantId, ticketId).pipe(
        Effect.map((clocks) =>
          clocks.map((clock): TicketClock => ({
            metric: clock.metric,
            cycle: clock.cycle,
            targetSource: clock.targetSource,
            agreementId: clock.agreementId,
            ...measure(clock, now),
          })),
        ),
      ),
  }
}

export type TicketClocks = ReturnType<typeof makeTicketClocks>
