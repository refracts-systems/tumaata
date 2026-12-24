import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { incidents, ticketEvents, tickets } from "../db/schema.ts"
import { Database, uuidv7 } from "../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  scopedCommand,
} from "../../../framework/modules/authorization/mod.ts"
import { NumberingService } from "../../../framework/modules/numbering/mod.ts"
import { WorkingCalendar } from "../../../erp/modules/situations/mod.ts"
import { HelpdeskCapabilities } from "./capabilities.ts"
import {
  AssignTicketInput,
  CreateIncidentInput,
  CreateTicketInput,
  GetIncidentInput,
  HelpdeskScopeInput,
  ListIncidentsInput,
  HelpdeskService,
  type Incident,
  LinkTicketInput,
  ListTicketsInput,
  ResolveIncidentInput,
  ResolveTicketInput,
  slaWorkingDays,
  type Ticket,
  type TicketEvent,
  type TicketEventKind,
  ticketPriorityOf,
  TicketQueryInput,
  TransitionTicketInput,
} from "./contract.ts"
import {
  IncidentInvalidState,
  IncidentNotFound,
  TicketAlreadyInIncident,
  TicketAssigneeRefused,
  TicketInvalidState,
  TicketNotFound,
  TicketSubjectRefused,
} from "./errors.ts"

type TicketRow = typeof tickets.$inferSelect

const unresolved = ["open", "in_progress", "waiting"] as const

const isUnresolved = (status: TicketRow["status"]) => unresolved.some((open) => open === status)

const toIncident = (
  row: typeof incidents.$inferSelect,
  ticketIds: ReadonlyArray<string>,
): Incident => ({
  id: row.id,
  tenantId: row.tenantId,
  title: row.title,
  status: row.status,
  createdBy: row.createdBy,
  createdAt: row.createdAt.toISOString(),
  resolution: row.resolution,
  resolvedAt: row.resolvedAt?.toISOString() ?? null,
  ticketIds,
})

export const makeHelpdeskService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const authorized = scopedCommand(authorization)
  const numbering = yield* NumberingService
  const calendar = yield* WorkingCalendar

  /** The database clock decides what is overdue (ADR-0126). */
  const databaseNow = database
    .query((db) => db.execute(sql`select now()::text as now`), "helpdesk.clock")
    .pipe(Effect.map((rows) => new Date(String(rows[0]?.["now"]))))

  const toTicket = (row: TicketRow, now: Date): Ticket => ({
    id: row.id,
    tenantId: row.tenantId,
    legalEntityId: row.legalEntityId,
    number: row.number,
    title: row.title,
    description: row.description,
    category: row.category,
    priority: row.priority,
    impact: row.impact,
    urgency: row.urgency,
    status: row.status,
    requester: row.requester,
    assignee: row.assignee,
    dueAt: row.dueAt.toISOString(),
    breached: isUnresolved(row.status) && row.dueAt.getTime() < now.getTime(),
    resolution: row.resolution,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    incidentId: row.incidentId,
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    createdAt: row.createdAt.toISOString(),
  })

  /** Writes one history row per changed ticket, in the caller's transaction (ADR-0190). */
  const record = (
    changed: ReadonlyArray<TicketRow>,
    event: { readonly kind: TicketEventKind; readonly actor: string; readonly note?: string },
    now: Date,
  ) =>
    changed.length === 0
      ? Effect.void
      : database
          .query(
            (db) =>
              db.insert(ticketEvents).values(
                changed.map((row) => ({
                  tenantId: row.tenantId,
                  ticketId: row.id,
                  kind: event.kind,
                  actor: event.actor,
                  status: row.status,
                  assignee: row.assignee,
                  note: event.note ?? null,
                  occurredAt: now,
                })),
              ),
            "helpdesk.ticket.record",
          )
          .pipe(Effect.asVoid)

  /** Whether the caller holds a capability, as a plain answer. */
  const holds = (
    principal: { readonly userAccountId: string; readonly sessionId: string },
    tenantId: string,
    capability: (typeof HelpdeskCapabilities)[keyof typeof HelpdeskCapabilities],
  ) =>
    authorization.authorize({ principal, tenantId, capability }).pipe(
      Effect.as(true),
      Effect.catchTag("AuthorizationDenied", () => Effect.succeed(false)),
    )

  const loadTicket = (tenantId: string, ticketId: string) =>
    database
      .query(
        (db) =>
          db
            .select()
            .from(tickets)
            .where(and(eq(tickets.tenantId, tenantId), eq(tickets.id, ticketId)))
            .for("update"),
        "helpdesk.ticket.lock",
      )
      .pipe(
        Effect.flatMap((rows) =>
          rows[0] === undefined
            ? Effect.fail(new TicketNotFound({ tenantId, ticketId }))
            : Effect.succeed(rows[0]),
        ),
      )

  /** A ticket the caller may see: their own as requester or assignee, or any with the read right. */
  const readable = (
    principal: { readonly userAccountId: string; readonly sessionId: string },
    row: TicketRow,
  ) =>
    row.requester === principal.userAccountId || row.assignee === principal.userAccountId
      ? Effect.succeed(true)
      : holds(principal, row.tenantId, HelpdeskCapabilities.ticketRead)

  const createTicket = Effect.fn("HelpdeskService.createTicket")(function* (
    input: Schema.Codec.Encoded<typeof CreateTicketInput>,
  ) {
    const decoded = yield* authorized(CreateTicketInput, HelpdeskCapabilities.ticketCreate)(input)

    if (decoded.subjectType?.startsWith("approvals.") === true) {
      return yield* Effect.fail(
        new TicketSubjectRefused({
          tenantId: decoded.tenantId,
          subjectType: decoded.subjectType,
        }),
      )
    }

    const { impact, urgency } = decoded

    const priority =
      impact === undefined || urgency === undefined
        ? (decoded.priority ?? "normal")
        : ticketPriorityOf[impact][urgency]

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const now = yield* databaseNow
        const id = uuidv7()

        const allocated = yield* numbering
          .allocate({
            tenantId: decoded.tenantId,
            scopeId: decoded.legalEntityId,
            documentType: "helpdesk.ticket",
            documentId: id,
            documentDate: now.toISOString().slice(0, 10),
            prefix: "HD/",
          })
          .pipe(Effect.catchTag("SchemaError", (error) => Effect.die(error)))

        const dueAt = yield* calendar.dueAfter({
          tenantId: decoded.tenantId,
          legalEntityId: decoded.legalEntityId,
          from: now.toISOString(),
          workingDays: slaWorkingDays[priority],
        })

        const [row] = yield* database.query(
          (db) =>
            db
              .insert(tickets)
              .values({
                id,
                tenantId: decoded.tenantId,
                legalEntityId: decoded.legalEntityId,
                number: allocated.number,
                title: decoded.title,
                description: decoded.description ?? "",
                category: decoded.category ?? "general",
                priority,
                impact: impact ?? null,
                urgency: urgency ?? null,
                requester: decoded.principal.userAccountId,
                dueAt: new Date(dueAt),
                subjectType: decoded.subjectType ?? null,
                subjectId: decoded.subjectId ?? null,
                createdAt: now,
              })
              .returning(),
          "helpdesk.ticket.create",
        )

        yield* record([row!], { kind: "created", actor: decoded.principal.userAccountId }, now)

        return toTicket(row!, now)
      }),
      "helpdesk.ticket.create.atomic",
    )
  })

  const readTicket = Effect.fnUntraced(function* (
    decoded: Schema.Schema.Type<typeof TicketQueryInput>,
  ) {
    const row = (yield* database.query(
      (db) =>
        db
          .select()
          .from(tickets)
          .where(and(eq(tickets.tenantId, decoded.tenantId), eq(tickets.id, decoded.ticketId))),
      "helpdesk.ticket.get",
    ))[0]

    // Another person's ticket reads as missing, not as forbidden.
    if (row === undefined || !(yield* readable(decoded.principal, row))) {
      return yield* Effect.fail(
        new TicketNotFound({ tenantId: decoded.tenantId, ticketId: decoded.ticketId }),
      )
    }

    return row
  })

  const getTicket = Effect.fn("HelpdeskService.getTicket")(function* (
    input: Schema.Codec.Encoded<typeof TicketQueryInput>,
  ) {
    const row = yield* readTicket(yield* Schema.decodeUnknownEffect(TicketQueryInput)(input))

    return toTicket(row, yield* databaseNow)
  })

  const listEvents = Effect.fn("HelpdeskService.listEvents")(function* (
    input: Schema.Codec.Encoded<typeof TicketQueryInput>,
  ) {
    const ticket = yield* readTicket(yield* Schema.decodeUnknownEffect(TicketQueryInput)(input))

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(ticketEvents)
          .where(
            and(eq(ticketEvents.tenantId, ticket.tenantId), eq(ticketEvents.ticketId, ticket.id)),
          )
          .orderBy(asc(ticketEvents.occurredAt), asc(ticketEvents.id)),
      "helpdesk.ticket.events",
    )

    return rows.map((row): TicketEvent => ({
      id: row.id,
      kind: row.kind,
      actor: row.actor,
      status: row.status,
      assignee: row.assignee,
      note: row.note,
      occurredAt: row.occurredAt.toISOString(),
    }))
  })

  const listMine = Effect.fn("HelpdeskService.listMine")(function* (
    input: Schema.Codec.Encoded<typeof ListTicketsInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ListTicketsInput)(input)
    const me = decoded.principal.userAccountId

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(tickets)
          .where(
            and(
              eq(tickets.tenantId, decoded.tenantId),
              or(eq(tickets.requester, me), eq(tickets.assignee, me)),
              decoded.legalEntityId === undefined
                ? undefined
                : eq(tickets.legalEntityId, decoded.legalEntityId),
            ),
          )
          .orderBy(asc(tickets.dueAt), asc(tickets.id))
          .limit(decoded.limit ?? 100),
      "helpdesk.ticket.mine",
    )

    const now = yield* databaseNow

    return rows.map((row) => toTicket(row, now))
  })

  const queue = Effect.fn("HelpdeskService.queue")(function* (
    input: Schema.Codec.Encoded<typeof ListTicketsInput>,
  ) {
    const decoded = yield* authorized(ListTicketsInput, HelpdeskCapabilities.ticketRead)(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(tickets)
          .where(
            and(
              eq(tickets.tenantId, decoded.tenantId),
              inArray(tickets.status, [...unresolved]),
              decoded.legalEntityId === undefined
                ? undefined
                : eq(tickets.legalEntityId, decoded.legalEntityId),
              decoded.assignee === undefined ? undefined : eq(tickets.assignee, decoded.assignee),
            ),
          )
          .orderBy(asc(tickets.dueAt), asc(tickets.id))
          .limit(decoded.limit ?? 100),
      "helpdesk.queue",
    )

    const now = yield* databaseNow

    return rows.map((row) => toTicket(row, now))
  })

  /** Applies a change to a locked ticket, records it, and returns the updated ticket. */
  const change = <E>(
    tenantId: string,
    ticketId: string,
    permitted: (row: TicketRow) => Effect.Effect<boolean, E>,
    set: (now: Date) => Partial<typeof tickets.$inferInsert>,
    from: ReadonlyArray<TicketRow["status"]>,
    event: { readonly kind: TicketEventKind; readonly actor: string; readonly note?: string },
  ) =>
    database.withTransaction(
      Effect.gen(function* () {
        const row = yield* loadTicket(tenantId, ticketId)

        // Someone who may not act on it is told it does not exist.
        if (!(yield* permitted(row)))
          return yield* Effect.fail(new TicketNotFound({ tenantId, ticketId }))

        if (!from.includes(row.status)) {
          return yield* Effect.fail(
            new TicketInvalidState({ tenantId, ticketId, status: row.status }),
          )
        }

        const now = yield* databaseNow

        const [updated] = yield* database.query(
          (db) =>
            db
              .update(tickets)
              .set({ ...set(now), updatedAt: now })
              .where(and(eq(tickets.tenantId, tenantId), eq(tickets.id, ticketId)))
              .returning(),
          "helpdesk.ticket.change",
        )

        yield* record([updated!], event, now)

        return toTicket(updated!, now)
      }),
      "helpdesk.ticket.change.atomic",
    )

  const assign = Effect.fn("HelpdeskService.assign")(function* (
    input: Schema.Codec.Encoded<typeof AssignTicketInput>,
  ) {
    const decoded = yield* authorized(AssignTicketInput, HelpdeskCapabilities.ticketAssign)(input)

    const { tenantId, ticketId, assignee } = decoded

    const agents = yield* authorization.listCapabilityHolders({
      tenantId,
      capability: HelpdeskCapabilities.ticketResolve,
    })

    if (!agents.includes(assignee)) {
      return yield* Effect.fail(new TicketAssigneeRefused({ tenantId, ticketId, assignee }))
    }

    return yield* change(
      tenantId,
      ticketId,
      () => Effect.succeed(true),
      () => ({ assignee, status: "in_progress" }),
      unresolved,
      { kind: "assigned", actor: decoded.principal.userAccountId },
    )
  })

  const transition = Effect.fn("HelpdeskService.transition")(function* (
    input: Schema.Codec.Encoded<typeof TransitionTicketInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(TransitionTicketInput)(input)

    return yield* change(
      decoded.tenantId,
      decoded.ticketId,
      (row) =>
        row.assignee === decoded.principal.userAccountId
          ? Effect.succeed(true)
          : holds(decoded.principal, decoded.tenantId, HelpdeskCapabilities.ticketResolve),
      () => ({ status: decoded.to }),
      unresolved,
      { kind: "transitioned", actor: decoded.principal.userAccountId },
    )
  })

  const resolve = Effect.fn("HelpdeskService.resolve")(function* (
    input: Schema.Codec.Encoded<typeof ResolveTicketInput>,
  ) {
    const decoded = yield* authorized(ResolveTicketInput, HelpdeskCapabilities.ticketResolve)(input)

    return yield* change(
      decoded.tenantId,
      decoded.ticketId,
      () => Effect.succeed(true),
      (now) => ({ status: "resolved", resolution: decoded.resolution, resolvedAt: now }),
      unresolved,
      { kind: "resolved", actor: decoded.principal.userAccountId, note: decoded.resolution },
    )
  })

  /** The requester of the ticket, or a resolver, may close or reopen it. */
  const byRequesterOrResolver =
    (principal: { readonly userAccountId: string; readonly sessionId: string }, tenantId: string) =>
    (row: TicketRow) =>
      row.requester === principal.userAccountId
        ? Effect.succeed(true)
        : holds(principal, tenantId, HelpdeskCapabilities.ticketResolve)

  const close = Effect.fn("HelpdeskService.close")(function* (
    input: Schema.Codec.Encoded<typeof TicketQueryInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(TicketQueryInput)(input)

    return yield* change(
      decoded.tenantId,
      decoded.ticketId,
      byRequesterOrResolver(decoded.principal, decoded.tenantId),
      () => ({ status: "closed" }),
      ["resolved"],
      { kind: "closed", actor: decoded.principal.userAccountId },
    )
  })

  const reopen = Effect.fn("HelpdeskService.reopen")(function* (
    input: Schema.Codec.Encoded<typeof TicketQueryInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(TicketQueryInput)(input)

    return yield* change(
      decoded.tenantId,
      decoded.ticketId,
      byRequesterOrResolver(decoded.principal, decoded.tenantId),
      () => ({ status: "open", resolution: null, resolvedAt: null }),
      ["resolved"],
      { kind: "reopened", actor: decoded.principal.userAccountId },
    )
  })

  const incidentOf = (tenantId: string, incidentId: string, lock: boolean) =>
    Effect.gen(function* () {
      const query = (db: Parameters<Parameters<typeof database.query>[0]>[0]) => {
        const base = db
          .select()
          .from(incidents)
          .where(and(eq(incidents.tenantId, tenantId), eq(incidents.id, incidentId)))

        return lock ? base.for("update") : base
      }

      const row = (yield* database.query(query, "helpdesk.incident.get"))[0]

      if (row === undefined)
        return yield* Effect.fail(new IncidentNotFound({ tenantId, incidentId }))

      const linked = yield* database.query(
        (db) =>
          db
            .select({ id: tickets.id })
            .from(tickets)
            .where(and(eq(tickets.tenantId, tenantId), eq(tickets.incidentId, incidentId)))
            .orderBy(asc(tickets.createdAt), asc(tickets.id)),
        "helpdesk.incident.tickets",
      )

      return toIncident(
        row,
        linked.map((ticket) => ticket.id),
      )
    })

  const createIncident = Effect.fn("HelpdeskService.createIncident")(function* (
    input: Schema.Codec.Encoded<typeof CreateIncidentInput>,
  ) {
    const decoded = yield* authorized(
      CreateIncidentInput,
      HelpdeskCapabilities.incidentCoordinate,
    )(input)

    const [row] = yield* database.query(
      (db) =>
        db
          .insert(incidents)
          .values({
            tenantId: decoded.tenantId,
            title: decoded.title,
            createdBy: decoded.principal.userAccountId,
          })
          .returning({ id: incidents.id }),
      "helpdesk.incident.create",
    )

    return yield* incidentOf(decoded.tenantId, row!.id, false)
  })

  const linkTicket = Effect.fn("HelpdeskService.linkTicket")(function* (
    input: Schema.Codec.Encoded<typeof LinkTicketInput>,
  ) {
    const decoded = yield* authorized(
      LinkTicketInput,
      HelpdeskCapabilities.incidentCoordinate,
    )(input)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const incident = yield* incidentOf(decoded.tenantId, decoded.incidentId, true)

        if (incident.status !== "open") {
          return yield* Effect.fail(
            new IncidentInvalidState({
              tenantId: decoded.tenantId,
              incidentId: decoded.incidentId,
            }),
          )
        }

        const ticket = yield* loadTicket(decoded.tenantId, decoded.ticketId)

        if (ticket.incidentId !== null && ticket.incidentId !== decoded.incidentId) {
          return yield* Effect.fail(
            new TicketAlreadyInIncident({
              tenantId: decoded.tenantId,
              ticketId: decoded.ticketId,
              incidentId: ticket.incidentId,
            }),
          )
        }

        // Linking again changes nothing, so it leaves no second history row.
        if (ticket.incidentId === null) {
          const now = yield* databaseNow

          yield* database.query(
            (db) =>
              db
                .update(tickets)
                .set({ incidentId: decoded.incidentId, updatedAt: now })
                .where(
                  and(eq(tickets.tenantId, decoded.tenantId), eq(tickets.id, decoded.ticketId)),
                ),
            "helpdesk.incident.link",
          )

          yield* record(
            [ticket],
            { kind: "linked", actor: decoded.principal.userAccountId, note: incident.title },
            now,
          )
        }

        return yield* incidentOf(decoded.tenantId, decoded.incidentId, false)
      }),
      "helpdesk.incident.link.atomic",
    )
  })

  const resolveIncident = Effect.fn("HelpdeskService.resolveIncident")(function* (
    input: Schema.Codec.Encoded<typeof ResolveIncidentInput>,
  ) {
    const decoded = yield* authorized(
      ResolveIncidentInput,
      HelpdeskCapabilities.incidentCoordinate,
    )(input)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const incident = yield* incidentOf(decoded.tenantId, decoded.incidentId, true)

        if (incident.status !== "open") {
          return yield* Effect.fail(
            new IncidentInvalidState({
              tenantId: decoded.tenantId,
              incidentId: decoded.incidentId,
            }),
          )
        }

        const now = yield* databaseNow

        // Only the tickets still open are resolved; those already resolved keep their own note.
        const resolvedTickets = yield* database.query(
          (db) =>
            db
              .update(tickets)
              .set({
                status: "resolved",
                resolution: decoded.resolution,
                resolvedAt: now,
                updatedAt: now,
              })
              .where(
                and(
                  eq(tickets.tenantId, decoded.tenantId),
                  eq(tickets.incidentId, decoded.incidentId),
                  inArray(tickets.status, [...unresolved]),
                  isNull(tickets.resolvedAt),
                ),
              )
              .returning(),
          "helpdesk.incident.resolve_tickets",
        )

        yield* record(
          resolvedTickets,
          {
            kind: "resolved",
            actor: decoded.principal.userAccountId,
            note: decoded.resolution,
          },
          now,
        )

        yield* database.query(
          (db) =>
            db
              .update(incidents)
              .set({
                status: "resolved",
                resolution: decoded.resolution,
                resolvedAt: now,
                updatedAt: now,
              })
              .where(
                and(eq(incidents.tenantId, decoded.tenantId), eq(incidents.id, decoded.incidentId)),
              ),
          "helpdesk.incident.resolve",
        )

        return yield* incidentOf(decoded.tenantId, decoded.incidentId, false)
      }),
      "helpdesk.incident.resolve.atomic",
    )
  })

  const listIncidents = Effect.fn("HelpdeskService.listIncidents")(function* (
    input: Schema.Codec.Encoded<typeof ListIncidentsInput>,
  ) {
    const decoded = yield* authorized(ListIncidentsInput, HelpdeskCapabilities.ticketRead)(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(incidents)
          .where(
            and(
              eq(incidents.tenantId, decoded.tenantId),
              decoded.status === undefined ? undefined : eq(incidents.status, decoded.status),
            ),
          )
          .orderBy(asc(incidents.status), desc(incidents.createdAt), desc(incidents.id))
          .limit(decoded.limit ?? 50),
      "helpdesk.incident.list",
    )

    if (rows.length === 0) return []

    const linked = yield* database.query(
      (db) =>
        db
          .select({ id: tickets.id, incidentId: tickets.incidentId })
          .from(tickets)
          .where(
            and(
              eq(tickets.tenantId, decoded.tenantId),
              inArray(
                tickets.incidentId,
                rows.map((row) => row.id),
              ),
            ),
          )
          .orderBy(asc(tickets.id)),
      "helpdesk.incident.list_tickets",
    )

    return rows.map((row) =>
      toIncident(
        row,
        linked.flatMap((ticket) => (ticket.incidentId === row.id ? [ticket.id] : [])),
      ),
    )
  })

  const listAgents = Effect.fn("HelpdeskService.listAgents")(function* (
    input: Schema.Codec.Encoded<typeof HelpdeskScopeInput>,
  ) {
    const { tenantId } = yield* authorized(
      HelpdeskScopeInput,
      HelpdeskCapabilities.ticketAssign,
    )(input)

    return yield* authorization.listCapabilityHolders({
      tenantId,
      capability: HelpdeskCapabilities.ticketResolve,
    })
  })

  const listCategories = Effect.fn("HelpdeskService.listCategories")(function* (
    input: Schema.Codec.Encoded<typeof HelpdeskScopeInput>,
  ) {
    const { tenantId } = yield* authorized(
      HelpdeskScopeInput,
      HelpdeskCapabilities.ticketCreate,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .selectDistinct({ category: tickets.category })
          .from(tickets)
          .where(eq(tickets.tenantId, tenantId))
          .orderBy(asc(tickets.category))
          .limit(200),
      "helpdesk.ticket.categories",
    )

    return rows.map((row) => row.category)
  })

  const getIncident = Effect.fn("HelpdeskService.getIncident")(function* (
    input: Schema.Codec.Encoded<typeof GetIncidentInput>,
  ) {
    const decoded = yield* authorized(GetIncidentInput, HelpdeskCapabilities.ticketRead)(input)

    return yield* incidentOf(decoded.tenantId, decoded.incidentId, false)
  })

  return {
    createTicket,
    getTicket,
    listEvents,
    listMine,
    queue,
    assign,
    transition,
    resolve,
    close,
    reopen,
    createIncident,
    linkTicket,
    resolveIncident,
    getIncident,
    listIncidents,
    listAgents,
    listCategories,
  } satisfies HelpdeskService
})

export const HelpdeskLive = Layer.effect(HelpdeskService, makeHelpdeskService)
