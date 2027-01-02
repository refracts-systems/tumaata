import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm"
import type { PgUpdateSetSource } from "drizzle-orm/pg-core"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { incidents, serviceTargets, ticketEvents, ticketMessages, tickets } from "../db/schema.ts"
import { Database, omitUndefined, uuidv7 } from "../../../framework/foundation/mod.ts"
import {
  type AuthorizationDenied,
  applicationOf,
  AuthorizationService,
  changeRule,
  legalEntityCommand,
  reachingCommand,
  scopedCommand,
} from "../../../framework/modules/authorization/mod.ts"
import { CustomFieldReferences } from "../../../framework/modules/custom-fields/mod.ts"
import { NumberingService } from "../../../framework/modules/numbering/mod.ts"
import { SalesDocumentService } from "../../../erp/modules/sales/mod.ts"
import { WorkingCalendar } from "../../../erp/modules/situations/mod.ts"
import { makeServiceAgreements, requireCustomer } from "./agreements.ts"
import { HelpdeskCapabilities } from "./capabilities.ts"
import { makeTicketClocks } from "./clocks.ts"
import {
  AskRequesterInput,
  AssignTicketInput,
  CreateIncidentInput,
  CreateTicketInput,
  GetIncidentInput,
  GetTargetsInput,
  HelpdeskScopeInput,
  ListAgentsInput,
  ListIncidentsInput,
  HelpdeskService,
  type Incident,
  LinkTicketInput,
  ListTicketsInput,
  MoveTicketTierInput,
  ReprioritizeTicketInput,
  ResolveIncidentInput,
  ResolveTicketInput,
  SendMessageInput,
  type ServiceTarget,
  SetTargetsInput,
  type Ticket,
  type TicketEvent,
  type TicketEventKind,
  type TicketLevel,
  type TicketMessage,
  type TicketPriority,
  ticketPriorityOf,
  TicketQueryInput,
  TicketTier,
  TransitionTicketInput,
} from "./contract.ts"
import {
  IncidentInvalidState,
  IncidentNotFound,
  TicketAlreadyInIncident,
  TicketAskRefused,
  TicketAssigneeRefused,
  TicketInvalidState,
  TicketNotFound,
  TicketSourceRefused,
  TicketSubjectRefused,
  TicketTierInvalid,
} from "./errors.ts"
import { makeHandovers } from "./handover.ts"
import { makeTicketHistory, type TicketRow } from "./history.ts"
import { makeTicketSources, sourceOf } from "./ticket-source.ts"
import { makeTicketReturns } from "./ticket-returns.ts"
import { makeTicketTime } from "./ticket-time.ts"

const unresolved = ["open", "in_progress", "waiting"] as const

const isUnresolved = (status: TicketRow["status"]) => unresolved.some((open) => open === status)

/** The database keeps a tier between 1 and 3. */
const tierOf = Schema.decodeUnknownSync(TicketTier)

/** Written by one agent for another, so a requester does not read them (ADR-0190 decision 5). */
const betweenAgents: ReadonlyArray<TicketEventKind> = [
  "raised",
  "returned",
  "handed_over",
  "reprioritized",
]

/** The longest a question may stop the clock without an answer. */
const longestReview = 30 * 86_400_000

/** Impact and urgency give the priority; a caller may name one instead (`HD-PRI-1`). */
const priorityOf = (given: {
  readonly priority?: TicketPriority
  readonly impact?: TicketLevel
  readonly urgency?: TicketLevel
}) => ({
  priority:
    given.impact === undefined || given.urgency === undefined
      ? (given.priority ?? "normal")
      : ticketPriorityOf[given.impact][given.urgency],
  impact: given.impact ?? null,
  urgency: given.urgency ?? null,
})

const toMessage = (row: typeof ticketMessages.$inferSelect): TicketMessage => ({
  id: row.id,
  author: row.author,
  toRequester: row.toRequester,
  body: row.body,
  sentAt: row.sentAt.toISOString(),
})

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
  // Incidents group tickets of any legal entity, so they need a tenant-wide grant (ADR-0187).
  const authorized = scopedCommand(authorization)
  const inLegalEntity = legalEntityCommand(authorization)
  const reaching = reachingCommand(authorization)
  const numbering = yield* NumberingService
  const calendar = yield* WorkingCalendar
  const sales = yield* SalesDocumentService
  const customers = (yield* CustomFieldReferences).target("party.party")

  // The application registers Party's documents; without them nobody can be named.
  if (customers === undefined) return yield* Effect.die("party.party is not referenceable")

  const clocks = makeTicketClocks(database, calendar)
  const agreements = makeServiceAgreements(database, authorization, calendar, customers)

  const history = makeTicketHistory(database)
  const { databaseNow, record } = history
  const handovers = makeHandovers(database, authorization, history)
  const time = makeTicketTime(database, authorization, calendar, history)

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
    tier: tierOf(row.tier),
    status: row.status,
    requester: row.requester,
    assignee: row.assignee,
    dueAt: row.dueAt.toISOString(),
    breached: isUnresolved(row.status) && row.dueAt.getTime() < now.getTime(),
    resolution: row.resolution,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    incidentId: row.incidentId,
    customerId: row.customerId,
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    source: sourceOf(row),
    createdAt: row.createdAt.toISOString(),
  })

  /** Whether the caller holds a capability in the ticket's legal entity, as a plain answer. */
  const holds = (
    principal: { readonly userAccountId: string; readonly sessionId: string },
    { tenantId, legalEntityId }: Pick<TicketRow, "tenantId" | "legalEntityId">,
    capability: (typeof HelpdeskCapabilities)[keyof typeof HelpdeskCapabilities],
  ) =>
    authorization.authorize({ principal, tenantId, capability, legalEntityId }).pipe(
      Effect.as(true),
      Effect.catchTag("AuthorizationDenied", () => Effect.succeed(false)),
    )

  /** A record in a legal entity the caller does not reach is hidden, not forbidden. */
  const reaches = (check: Effect.Effect<void, AuthorizationDenied>) =>
    check.pipe(
      Effect.as(true),
      Effect.catchTag("AuthorizationDenied", () => Effect.succeed(false)),
    )

  /** Who may work a ticket of a legal entity; without one, whoever may work every ticket. */
  const agentsOf = (tenantId: string, legalEntityId: string | undefined) =>
    authorization.listCapabilityHolders({
      tenantId,
      capability: HelpdeskCapabilities.ticketResolve,
      ...omitUndefined({ legalEntityId }),
    })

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
      : holds(principal, row, HelpdeskCapabilities.ticketRead)

  const sources = makeTicketSources(database)

  /** The ticket that this source has already, for a caller who may see it. */
  const ticketOfSource = Effect.fnUntraced(function* (
    decoded: Schema.Schema.Type<typeof CreateTicketInput>,
  ) {
    const row = yield* sources.find(decoded)

    if (row === undefined) return undefined

    return (yield* readable(decoded.principal, row))
      ? toTicket(row, yield* databaseNow)
      : yield* Effect.fail(
          new TicketSourceRefused({ tenantId: decoded.tenantId, reason: "has_a_ticket" }),
        )
  })

  const createTicket = Effect.fn("HelpdeskService.createTicket")(function* (
    input: Schema.Codec.Encoded<typeof CreateTicketInput>,
  ) {
    const decoded = yield* inLegalEntity(
      CreateTicketInput,
      HelpdeskCapabilities.ticketCreate,
    )(input)

    const existing = yield* ticketOfSource(decoded)

    if (existing !== undefined) return existing

    return yield* openTicket(decoded).pipe(
      // Somebody else made a ticket of the same letter at this moment.
      Effect.catchIf(sources.isTaken, (error) =>
        Effect.flatMap(ticketOfSource(decoded), (ticket) =>
          ticket === undefined ? Effect.fail(error) : Effect.succeed(ticket),
        ),
      ),
    )
  })

  const openTicket = Effect.fnUntraced(function* (
    decoded: Schema.Schema.Type<typeof CreateTicketInput>,
  ) {
    if (decoded.subjectType?.startsWith("approvals.") === true) {
      return yield* Effect.fail(
        new TicketSubjectRefused({
          tenantId: decoded.tenantId,
          subjectType: decoded.subjectType,
        }),
      )
    }

    if (decoded.customerId !== undefined) {
      yield* requireCustomer(customers, decoded, decoded.customerId)
    }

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
                ...priorityOf(decoded),
                requester: decoded.principal.userAccountId,
                // The clock that starts below says when it is due.
                dueAt: now,
                customerId: decoded.customerId ?? null,
                subjectType: decoded.subjectType ?? null,
                subjectId: decoded.subjectId ?? null,
                sourceApplicationId: applicationOf(decoded.principal) ?? null,
                sourceReference: decoded.sourceReference ?? null,
                createdAt: now,
              })
              .returning(),
          "helpdesk.ticket.create",
        )

        const actor = decoded.principal.userAccountId
        yield* record([row!], { kind: "created", actor }, now)

        return toTicket(yield* clocks.begin(row!, actor, now), now)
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
    const { principal, ...query } = yield* Schema.decodeUnknownEffect(TicketQueryInput)(input)
    const ticket = yield* readTicket({ principal, ...query })

    const isAgent =
      ticket.assignee === principal.userAccountId ||
      (yield* holds(principal, ticket, HelpdeskCapabilities.ticketRead))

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
      tier: tierOf(row.tier),
      note: isAgent || !betweenAgents.includes(row.kind) ? row.note : null,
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
    const { decoded, within } = yield* reaching(
      ListTicketsInput,
      HelpdeskCapabilities.ticketRead,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(tickets)
          .where(
            and(
              eq(tickets.tenantId, decoded.tenantId),
              within(tickets.legalEntityId),
              inArray(tickets.status, [...unresolved]),
              decoded.legalEntityId === undefined
                ? undefined
                : eq(tickets.legalEntityId, decoded.legalEntityId),
              decoded.assignee === undefined ? undefined : eq(tickets.assignee, decoded.assignee),
              decoded.tier === undefined ? undefined : eq(tickets.tier, decoded.tier),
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
    set: (now: Date) => PgUpdateSetSource<typeof tickets>,
    from: ReadonlyArray<TicketRow["status"]>,
    event: { readonly kind: TicketEventKind; readonly actor: string; readonly note?: string },
    /** Changes the ticket's clocks; unless told otherwise, a ticket no longer waiting goes on. */
    settle: (row: TicketRow, now: Date) => ReturnType<typeof clocks.resume> = (row, now) =>
      row.status === "waiting"
        ? Effect.succeed(row)
        : clocks.resume(row, { cause: "resumed", actor: event.actor }, now),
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

        return toTicket(yield* settle(updated!, now), now)
      }),
      "helpdesk.ticket.change.atomic",
    )

  const assign = Effect.fn("HelpdeskService.assign")(function* (
    input: Schema.Codec.Encoded<typeof AssignTicketInput>,
  ) {
    const { decoded, require } = yield* reaching(
      AssignTicketInput,
      HelpdeskCapabilities.ticketAssign,
    )(input)

    const { tenantId, ticketId, assignee } = decoded

    const permitted = Effect.fnUntraced(function* (row: TicketRow) {
      if (!(yield* reaches(require(row.legalEntityId)))) return false

      const agents = yield* agentsOf(tenantId, row.legalEntityId)

      return (
        agents.includes(assignee) ||
        (yield* Effect.fail(new TicketAssigneeRefused({ tenantId, ticketId, assignee })))
      )
    })

    return yield* change(
      tenantId,
      ticketId,
      permitted,
      () => ({ assignee, status: "in_progress" }),
      unresolved,
      { kind: "assigned", actor: decoded.principal.userAccountId },
    )
  })

  /** The assignee, or whoever may resolve tickets. */
  const byAssigneeOrResolver =
    (principal: { readonly userAccountId: string; readonly sessionId: string }) =>
    (row: TicketRow) =>
      row.assignee === principal.userAccountId
        ? Effect.succeed(true)
        : holds(principal, row, HelpdeskCapabilities.ticketResolve)

  /** Moves a ticket one tier, where it waits in the queue for someone to take it. */
  const moveTier = Effect.fnUntraced(function* (
    input: Schema.Codec.Encoded<typeof MoveTicketTierInput>,
    kind: "raised" | "returned",
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(MoveTicketTierInput)(input)
    const { principal, tenantId, ticketId, note } = decoded
    const step = kind === "raised" ? 1 : -1
    const last = kind === "raised" ? 3 : 1
    const permitted = byAssigneeOrResolver(principal)

    return yield* change(
      tenantId,
      ticketId,
      (row) =>
        permitted(row).pipe(
          Effect.tap((allowed) =>
            allowed && row.tier === last
              ? Effect.fail(new TicketTierInvalid({ tenantId, ticketId, tier: last }))
              : Effect.void,
          ),
        ),
      () => ({ tier: sql`${tickets.tier} + ${step}`, status: "open", assignee: null }),
      unresolved,
      { kind, actor: principal.userAccountId, note },
    )
  })

  const raise = Effect.fn("HelpdeskService.raise")(
    (input: Schema.Codec.Encoded<typeof MoveTicketTierInput>) => moveTier(input, "raised"),
  )

  const returnTicket = Effect.fn("HelpdeskService.returnTicket")(
    (input: Schema.Codec.Encoded<typeof MoveTicketTierInput>) => moveTier(input, "returned"),
  )

  const transition = Effect.fn("HelpdeskService.transition")(function* (
    input: Schema.Codec.Encoded<typeof TransitionTicketInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(TransitionTicketInput)(input)

    return yield* change(
      decoded.tenantId,
      decoded.ticketId,
      byAssigneeOrResolver(decoded.principal),
      () => ({ status: decoded.to }),
      unresolved,
      { kind: "transitioned", actor: decoded.principal.userAccountId },
    )
  })

  const resolve = Effect.fn("HelpdeskService.resolve")(function* (
    input: Schema.Codec.Encoded<typeof ResolveTicketInput>,
  ) {
    const { decoded, require } = yield* reaching(
      ResolveTicketInput,
      HelpdeskCapabilities.ticketResolve,
    )(input)

    return yield* change(
      decoded.tenantId,
      decoded.ticketId,
      (row) => reaches(require(row.legalEntityId)),
      (now) => ({ status: "resolved", resolution: decoded.resolution, resolvedAt: now }),
      unresolved,
      { kind: "resolved", actor: decoded.principal.userAccountId, note: decoded.resolution },
      (row, now) => clocks.finish(row, now).pipe(Effect.as(row)),
    )
  })

  const reprioritize = Effect.fn("HelpdeskService.reprioritize")(function* (
    input: Schema.Codec.Encoded<typeof ReprioritizeTicketInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ReprioritizeTicketInput)(input)
    const actor = decoded.principal.userAccountId

    return yield* change(
      decoded.tenantId,
      decoded.ticketId,
      byAssigneeOrResolver(decoded.principal),
      () => priorityOf(decoded),
      unresolved,
      { kind: "reprioritized", actor, note: decoded.note },
      (row, now) => clocks.retarget(row, actor, now),
    )
  })

  const writeMessage = (
    { tenantId, id: ticketId }: TicketRow,
    message: { readonly author: string; readonly toRequester: boolean; readonly body: string },
    sentAt: Date,
  ) =>
    database
      .query(
        (db) =>
          db
            .insert(ticketMessages)
            .values({ tenantId, ticketId, ...message, sentAt })
            .returning(),
        "helpdesk.message.send",
      )
      .pipe(Effect.map((rows) => rows[0]!))

  /** Sends a question and lets the work wait for its answer (ADR-0198 decision 3). */
  const askRequester = Effect.fn("HelpdeskService.askRequester")(function* (
    input: Schema.Codec.Encoded<typeof AskRequesterInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(AskRequesterInput)(input)
    const { principal, tenantId, ticketId, body, reason } = decoded
    const actor = principal.userAccountId
    const reviewAt = new Date(decoded.reviewAt)
    const works = byAssigneeOrResolver(principal)

    const permitted = Effect.fnUntraced(function* (row: TicketRow) {
      if (!(yield* works(row))) return false

      if (row.requester === actor) {
        return yield* Effect.fail(
          new TicketAskRefused({ tenantId, ticketId, reason: "own_ticket" }),
        )
      }

      const wait = reviewAt.getTime() - (yield* databaseNow).getTime()

      return wait > 0 && wait <= longestReview
        ? true
        : yield* Effect.fail(new TicketAskRefused({ tenantId, ticketId, reason: "review_time" }))
    })

    return yield* change(
      tenantId,
      ticketId,
      permitted,
      () => ({ status: "waiting" }),
      unresolved,
      { kind: "asked", actor, note: reason },
      Effect.fnUntraced(function* (row, now) {
        const message = yield* writeMessage(row, { author: actor, toRequester: true, body }, now)
        yield* clocks.answered(row, now)

        return yield* clocks.pause(
          row,
          { actor, note: reason, messageId: message.id, reviewAt },
          now,
        )
      }),
    )
  })

  const sendMessage = Effect.fn("HelpdeskService.sendMessage")(function* (
    input: Schema.Codec.Encoded<typeof SendMessageInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(SendMessageInput)(input)
    const { principal, tenantId, ticketId, body } = decoded
    const author = principal.userAccountId

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const row = yield* loadTicket(tenantId, ticketId)
        const toRequester = row.requester !== author

        if (toRequester && !(yield* byAssigneeOrResolver(principal)(row))) {
          return yield* Effect.fail(new TicketNotFound({ tenantId, ticketId }))
        }

        if (!isUnresolved(row.status)) {
          return yield* Effect.fail(
            new TicketInvalidState({ tenantId, ticketId, status: row.status }),
          )
        }

        const now = yield* databaseNow
        const message = yield* writeMessage(row, { author, toRequester, body }, now)

        if (toRequester) {
          yield* clocks.answered(row, now)
        } else if (row.status === "waiting") {
          // The answer the work waited for: it goes on, with whoever has it.
          const [updated] = yield* database.query(
            (db) =>
              db
                .update(tickets)
                .set({ status: row.assignee === null ? "open" : "in_progress", updatedAt: now })
                .where(and(eq(tickets.tenantId, tenantId), eq(tickets.id, ticketId)))
                .returning(),
            "helpdesk.ticket.answered",
          )

          yield* record([updated!], { kind: "answered", actor: author }, now)

          yield* clocks.resume(
            updated!,
            { cause: "answered", actor: author, messageId: message.id },
            now,
          )
        }

        return toMessage(message)
      }),
      "helpdesk.message.send.atomic",
    )
  })

  const listMessages = Effect.fn("HelpdeskService.listMessages")(function* (
    input: Schema.Codec.Encoded<typeof TicketQueryInput>,
  ) {
    const ticket = yield* readTicket(yield* Schema.decodeUnknownEffect(TicketQueryInput)(input))

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(ticketMessages)
          .where(
            and(
              eq(ticketMessages.tenantId, ticket.tenantId),
              eq(ticketMessages.ticketId, ticket.id),
            ),
          )
          .orderBy(asc(ticketMessages.sentAt), asc(ticketMessages.id)),
      "helpdesk.message.list",
    )

    return rows.map(toMessage)
  })

  const listClocks = Effect.fn("HelpdeskService.listClocks")(function* (
    input: Schema.Codec.Encoded<typeof TicketQueryInput>,
  ) {
    const { tenantId, id } = yield* readTicket(
      yield* Schema.decodeUnknownEffect(TicketQueryInput)(input),
    )

    return yield* clocks.list(tenantId, id, yield* databaseNow)
  })

  const targetsOf = ({ tenantId, legalEntityId }: Pick<TicketRow, "tenantId" | "legalEntityId">) =>
    database.query(
      (db) =>
        db
          .select({
            category: serviceTargets.category,
            priority: serviceTargets.priority,
            firstResponseMinutes: serviceTargets.firstResponseMinutes,
            resolutionMinutes: serviceTargets.resolutionMinutes,
          })
          .from(serviceTargets)
          .where(
            and(
              eq(serviceTargets.tenantId, tenantId),
              eq(serviceTargets.legalEntityId, legalEntityId),
            ),
          )
          .orderBy(sql`${serviceTargets.category} nulls first`, asc(serviceTargets.priority)),
      "helpdesk.target.list",
    ) satisfies Effect.Effect<ReadonlyArray<ServiceTarget>, unknown>

  const getTargets = Effect.fn("HelpdeskService.getTargets")(function* (
    input: Schema.Codec.Encoded<typeof GetTargetsInput>,
  ) {
    return yield* targetsOf(
      yield* inLegalEntity(GetTargetsInput, HelpdeskCapabilities.ticketRead)(input),
    )
  })

  const setTargets = Effect.fn("HelpdeskService.setTargets")(function* (
    input: Schema.Codec.Encoded<typeof SetTargetsInput>,
  ) {
    const decoded = yield* inLegalEntity(
      SetTargetsInput,
      HelpdeskCapabilities.targetConfigure,
    )(input)

    const { tenantId, legalEntityId, targets, principal } = decoded

    return yield* changeRule(database, {
      tenantId,
      changedBy: principal.userAccountId,
      rule: "helpdesk.service_target",
      legalEntityId,
      note: decoded,
      read: targetsOf(decoded),
      write: Effect.gen(function* () {
        yield* database.query(
          (db) =>
            db
              .delete(serviceTargets)
              .where(
                and(
                  eq(serviceTargets.tenantId, tenantId),
                  eq(serviceTargets.legalEntityId, legalEntityId),
                ),
              ),
          "helpdesk.target.clear",
        )

        if (targets.length > 0) {
          yield* database.query(
            (db) =>
              db.insert(serviceTargets).values(
                targets.map((target) => ({
                  ...target,
                  tenantId,
                  legalEntityId,
                  setBy: principal.userAccountId,
                })),
              ),
            "helpdesk.target.set",
          )
        }

        return yield* targetsOf(decoded)
      }),
    })
  })

  /** The requester of the ticket, or a resolver, may close or reopen it. */
  const byRequesterOrResolver =
    (principal: { readonly userAccountId: string; readonly sessionId: string }) =>
    (row: TicketRow) =>
      row.requester === principal.userAccountId
        ? Effect.succeed(true)
        : holds(principal, row, HelpdeskCapabilities.ticketResolve)

  const close = Effect.fn("HelpdeskService.close")(function* (
    input: Schema.Codec.Encoded<typeof TicketQueryInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(TicketQueryInput)(input)

    return yield* change(
      decoded.tenantId,
      decoded.ticketId,
      byRequesterOrResolver(decoded.principal),
      () => ({ status: "closed" }),
      ["resolved"],
      { kind: "closed", actor: decoded.principal.userAccountId },
      Effect.succeed,
    )
  })

  const reopen = Effect.fn("HelpdeskService.reopen")(function* (
    input: Schema.Codec.Encoded<typeof TicketQueryInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(TicketQueryInput)(input)

    return yield* change(
      decoded.tenantId,
      decoded.ticketId,
      byRequesterOrResolver(decoded.principal),
      () => ({ status: "open", resolution: null, resolvedAt: null }),
      ["resolved"],
      { kind: "reopened", actor: decoded.principal.userAccountId },
      (row, now) => clocks.again(row, decoded.principal.userAccountId, now),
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

        yield* Effect.forEach(resolvedTickets, (ticket) => clocks.finish(ticket, now), {
          discard: true,
        })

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
    input: Schema.Codec.Encoded<typeof ListAgentsInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ListAgentsInput)(input)
    const { tenantId, legalEntityId } = decoded

    yield* authorization.authorize({
      ...decoded,
      capability: HelpdeskCapabilities.ticketAssign,
    })

    return yield* agentsOf(tenantId, legalEntityId)
  })

  const listCategories = Effect.fn("HelpdeskService.listCategories")(function* (
    input: Schema.Codec.Encoded<typeof HelpdeskScopeInput>,
  ) {
    const {
      decoded: { tenantId },
      within,
    } = yield* reaching(HelpdeskScopeInput, HelpdeskCapabilities.ticketCreate)(input)

    const rows = yield* database.query(
      (db) =>
        db
          .selectDistinct({ category: tickets.category })
          .from(tickets)
          .where(and(eq(tickets.tenantId, tenantId), within(tickets.legalEntityId)))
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

  const returns = makeTicketReturns(
    database,
    sales,
    {
      lock: loadTicket,
      works: (principal, row) => byAssigneeOrResolver(principal)(row),
      read: readTicket,
      isUnresolved,
    },
    history,
  )

  return {
    createTicket,
    getTicket,
    listEvents,
    listMine,
    queue,
    assign,
    transition,
    raise,
    returnTicket,
    reprioritize,
    listMessages,
    sendMessage,
    askRequester,
    listClocks,
    getTargets,
    setTargets,
    ...handovers,
    ...agreements,
    ...returns,
    ...time,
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
