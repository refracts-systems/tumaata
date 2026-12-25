import { and, asc, desc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import {
  nonWorkingDays,
  situationFollows,
  situationInbox,
  situations,
  workingCalendars,
} from "../../../../db/schema/situations.ts"
import {
  Database,
  DurableJobEnqueuer,
  omitUndefined,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import type { CapabilityType } from "../../../../framework/modules/authorization/mod.ts"
import {
  AuthorizationService,
  legalEntityCommand,
  reachingCommand,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { MessagingService } from "../../../../framework/modules/messaging/mod.ts"
import { ProcessJobTimes, ProcessSituationJobTypes } from "../../process/mod.ts"
import { makeHoursStore } from "./working-calendar.ts"
import { defaultWeekdays } from "./calendar-store.ts"
import { defaultHours, type ServiceHours } from "./service-time.ts"
import { escalationCapability, SituationsCapabilities } from "./capabilities.ts"
import {
  AdvanceInput,
  AdvanceSituationInput,
  AssignSituationsInput,
  ListAssigneesInput,
  type Calendar,
  ConfigureCalendarInput,
  DetectInput,
  DetectionTimesInput,
  detectorKey,
  type Detection,
  type Follow,
  FollowInput,
  GetCalendarInput,
  PublishServiceHoursInput,
  type InboxItem,
  ListFollowsInput,
  ListInboxInput,
  ListSituationsInput,
  MarkReadInput,
  type NextStep,
  type Situation,
  SituationsService,
  SuggestNextStepsInput,
  UnfollowInput,
} from "./contract.ts"
import {
  CalendarInvalid,
  FollowNotAllowed,
  FollowNotFound,
  OwnerNotEligible,
  SituationAlreadyOwned,
  SituationNotFound,
} from "./errors.ts"
import {
  SituationEscalatedEvent,
  SituationOpenedEvent,
  SituationRaisedEvent,
  SituationReturnedEvent,
  SituationResolvedEvent,
} from "./events.ts"
import { makeOwnerSources } from "./owner-sources.ts"
import {
  isTenantSource,
  type Finding,
  type Found,
  type SituationScope,
  type SituationSource,
  SituationSources,
} from "./sources.ts"
import {
  firstEscalationDue,
  flowOf,
  isWorse,
  LegalEntitySituationTypes,
  nextEscalation,
  nextStepOf,
  type NextStepRule,
  type SituationType,
  TenantSituationTypes,
} from "./rules.ts"

type Row = typeof situations.$inferSelect

const statusFilter = (status: "open" | "resolved" | undefined) => {
  if (status === "open") return isNull(situations.resolvedAt)

  return status === "resolved" ? sql`${situations.resolvedAt} is not null` : undefined
}

const toSituation = (row: Row): Situation => ({
  id: row.id,
  tenantId: row.tenantId,
  legalEntityId: row.legalEntityId,
  // SAFETY: the type column is constrained to the detected types.
  type: row.type as SituationType,
  // SAFETY: the flow column is constrained to the flows.
  flow: row.flow as Situation["flow"],
  subjectType: row.subjectType,
  subjectId: row.subjectId,
  severity: row.severity,
  ownerId: row.ownerId,
  escalationLevel: row.escalationLevel,
  escalationDueAt: row.escalationDueAt?.toISOString() ?? null,
  detectedAt: row.detectedAt.toISOString(),
  resolvedAt: row.resolvedAt?.toISOString() ?? null,
})

type Scope = SituationScope<string | null>

const consumerId = "situations.inbox.v1"

const eventOf = {
  opened: SituationOpenedEvent,
  raised: SituationRaisedEvent,
  returned: SituationReturnedEvent,
  escalated: SituationEscalatedEvent,
  resolved: SituationResolvedEvent,
} as const

const ofPlace = (legalEntityId: string | null) =>
  legalEntityId === null
    ? isNull(situations.legalEntityId)
    : eq(situations.legalEntityId, legalEntityId)

type Notice = keyof typeof eventOf

const once: ReadonlySet<Notice> = new Set<Notice>(["opened", "resolved"])

/** A situation of the whole tenant names no legal entity, which asks for a tenant-wide grant. */
const inEntity = (legalEntityId: string | null) =>
  omitUndefined({ legalEntityId: legalEntityId ?? undefined })

export const makeSituationsService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const authorized = scopedCommand(authorization)
  const authorizedIn = legalEntityCommand(authorization)
  const reaching = reachingCommand(authorization)
  const messaging = yield* MessagingService
  const hours = makeHoursStore(database)
  const jobs = yield* DurableJobEnqueuer
  const jobTimes = yield* ProcessJobTimes
  const sources = [...(yield* makeOwnerSources), ...(yield* SituationSources)]

  /** The database clock is the time authority (ADR-0126); a caller may name an instant to test. */
  const instantOf = (at: string | undefined) =>
    at === undefined
      ? database
          .query((db) => db.execute(sql`select now()::text as now`), "situations.clock")
          .pipe(Effect.map((rows) => new Date(String(rows[0]?.["now"]))))
      : Effect.succeed(new Date(at))

  /** What belongs to the whole tenant counts Monday to Friday, because no entity's days are its own. */
  const loadHours = (tenantId: string, legalEntityId: string | null) =>
    legalEntityId === null
      ? Effect.succeed(defaultHours(defaultWeekdays, []))
      : hours.load({ tenantId, legalEntityId })

  /** Delivers one event to the people it concerns, once: its followers, and any extra recipients. */
  const deliver = Effect.fn("SituationsService.deliver")(function* (
    row: Row,
    kind: Notice,
    eventId: string,
    extraRecipients: ReadonlyArray<string>,
  ) {
    const followers = yield* database.query(
      (db) =>
        db
          .select({ userId: situationFollows.userId })
          .from(situationFollows)
          .where(
            and(
              eq(situationFollows.tenantId, row.tenantId),
              or(
                inArray(situationFollows.flowType, [row.type, row.flow]),
                and(
                  eq(situationFollows.subjectType, row.subjectType),
                  eq(situationFollows.subjectId, row.subjectId),
                ),
              ),
            ),
          ),
      "situations.follows.matching",
    )

    // A follower who can no longer read is not told: following was never a right.
    const readers: Array<string> = []

    for (const userId of new Set(followers.map((follower) => follower.userId))) {
      const allowed = yield* authorization
        .authorize({
          principal: { userAccountId: userId, sessionId: "notification" },
          tenantId: row.tenantId,
          capability: SituationsCapabilities.situationRead,
          ...inEntity(row.legalEntityId),
        })
        .pipe(
          Effect.as(true),
          Effect.catchTag("AuthorizationDenied", () => Effect.succeed(false)),
        )

      if (allowed) readers.push(userId)
    }

    const recipients = [...new Set([...readers, ...extraRecipients])]

    if (recipients.length === 0) return

    yield* database.query(
      (db) =>
        db
          .insert(situationInbox)
          .values(
            recipients.map((userId) => ({
              tenantId: row.tenantId,
              userId,
              situationId: row.id,
              eventId,
              kind,
              severity: row.severity,
              escalationLevel: row.escalationLevel,
            })),
          )
          .onConflictDoNothing(),
      "situations.inbox.deliver",
    )
  })

  /** Publishes the event through Messaging and has the inbox consumer deliver it once. */
  const publish = Effect.fn("SituationsService.publish")(function* (
    principalId: string,
    row: Row,
    kind: Notice,
    occurredAt: Date,
    extraRecipients: ReadonlyArray<string>,
  ) {
    const eventId = uuidv7()

    const entry = eventOf[kind]

    yield* messaging.append({
      eventId,
      eventType: entry.id,
      eventVersion: entry.version,
      tenantId: row.tenantId,
      aggregateType: entry.aggregateType,
      aggregateId: row.id,
      commandId: uuidv7(),
      correlationId: row.id,
      causationId: null,
      // Only the run that moved the row publishes. A situation opens and ends once; the rest can happen
      // again, so it names its instant.
      idempotencyKey: [
        row.id,
        kind,
        row.escalationLevel,
        ...(once.has(kind) ? [] : [occurredAt.toISOString()]),
      ].join(":"),
      actorPrincipalId: principalId,
      occurredAt: occurredAt.toISOString(),
      payload: {
        situationId: row.id,
        type: row.type,
        ...inEntity(row.legalEntityId),
        severity: row.severity,
        escalationLevel: row.escalationLevel,
      },
    })

    yield* messaging.consumeOnce(
      { tenantId: row.tenantId, consumerId, eventId },
      deliver(row, kind, eventId, extraRecipients),
    )

    return eventId
  })

  /** Who holds a capability for the situations of an entity (ADR-0187), or tenant-wide for none. */
  const holdersOf = (tenantId: string, legalEntityId: string | null, capability: CapabilityType) =>
    authorization.listCapabilityHolders({ tenantId, legalEntityId, capability })

  /**
   * Schedules the next step of a situation's escalation run at its due time. The key names the
   * level and the due time, so repeating it is a no-op and a moved due time gets its own job.
   */
  const scheduleEscalation = Effect.fn("SituationsService.scheduleEscalation")(function* (
    row: Row,
  ) {
    if (row.escalationDueAt === null || row.ownerId !== null || row.resolvedAt !== null) return

    yield* jobs.enqueue({
      tenantId: row.tenantId,
      jobType: ProcessSituationJobTypes.escalate,
      idempotencyKey: `${row.id}:${row.escalationLevel}:${row.escalationDueAt.toISOString()}`,
      priority: 0,
      payload: { situationId: row.id, level: row.escalationLevel },
      correlationId: row.id,
      scheduledAt: row.escalationDueAt.toISOString(),
    })
  })

  /** Who a finding names, besides the followers. */
  const toldOf = Effect.fnUntraced(function* (scope: Scope, { notify, tell }: Finding) {
    const holders =
      notify === undefined ? [] : yield* holdersOf(scope.tenantId, scope.legalEntityId, notify)

    return [...new Set([...holders, ...(tell ?? [])])]
  })

  /** Opens a situation for a subject that has none; false if another run opened it first. */
  const openOne = Effect.fn("SituationsService.openOne")(function* (
    scope: Scope,
    type: SituationType,
    subjectId: string,
    finding: Finding,
    at: Date,
    serviceHours: ServiceHours,
  ) {
    const [row] = yield* database.query(
      (db) =>
        db
          .insert(situations)
          .values({
            tenantId: scope.tenantId,
            legalEntityId: scope.legalEntityId,
            type,
            flow: flowOf(type, finding.flow),
            subjectType: finding.subjectType,
            subjectId,
            severity: finding.severity,
            detectedAt: at,
            escalationDueAt: firstEscalationDue(finding.severity, at, serviceHours),
          })
          .onConflictDoNothing()
          .returning(),
      "situations.open.insert",
    )

    if (row === undefined) return false

    yield* publish(scope.principal.userAccountId, row, "opened", at, yield* toldOf(scope, finding))
    yield* scheduleEscalation(row)

    return true
  })

  /**
   * Brings an open situation's severity up to date. One that turns high is due sooner, and one that
   * got worse is told again; false if another run was first.
   */
  const reviseOne = Effect.fn("SituationsService.reviseOne")(function* (
    scope: Scope,
    existing: Row,
    finding: Finding,
    at: Date,
    serviceHours: ServiceHours,
  ) {
    const { severity } = finding

    const sooner =
      existing.ownerId === null && existing.escalationLevel === 0 && severity === "high"

    const [revised] = yield* database.query(
      (db) =>
        db
          .update(situations)
          .set({
            severity,
            escalationDueAt: sooner
              ? firstEscalationDue("high", existing.detectedAt, serviceHours)
              : existing.escalationDueAt,
          })
          .where(
            and(
              eq(situations.id, existing.id),
              eq(situations.severity, existing.severity),
              // Somebody can take it meanwhile, which ends its escalation.
              existing.ownerId === null ? isNull(situations.ownerId) : undefined,
              isNull(situations.resolvedAt),
            ),
          )
          .returning(),
      "situations.update",
    )

    if (revised === undefined) return false

    if (isWorse(severity, existing.severity)) {
      const told = [
        ...(yield* toldOf(scope, finding)),
        ...(revised.ownerId === null ? [] : [revised.ownerId]),
      ]

      yield* publish(scope.principal.userAccountId, revised, "raised", at, told)
    }

    yield* scheduleEscalation(revised)

    return true
  })

  /**
   * Gives a situation back whose owner can no longer own it, such as somebody who left. It
   * waits and escalates from now as if nobody had taken it; false if another run was first.
   */
  const returnOne = Effect.fn("SituationsService.returnOne")(function* (
    scope: Scope,
    existing: Row & { readonly ownerId: string },
    finding: Finding,
    at: Date,
    serviceHours: ServiceHours,
    owners: ReadonlyArray<string>,
  ) {
    const [returned] = yield* database.query(
      (db) =>
        db
          .update(situations)
          .set({
            ownerId: null,
            severity: finding.severity,
            escalationLevel: 0,
            escalationDueAt: firstEscalationDue(finding.severity, at, serviceHours),
          })
          .where(
            and(
              eq(situations.id, existing.id),
              eq(situations.ownerId, existing.ownerId),
              isNull(situations.resolvedAt),
            ),
          )
          .returning(),
      "situations.return",
    )

    if (returned === undefined) return false

    const told = [...(yield* toldOf(scope, finding)), ...owners]
    yield* publish(scope.principal.userAccountId, returned, "returned", at, told)
    yield* scheduleEscalation(returned)

    return true
  })

  /** Resolves a situation whose cause is gone; false if it was already resolved. */
  const closeOne = Effect.fn("SituationsService.closeOne")(function* (
    scope: Scope,
    row: Row,
    at: Date,
  ) {
    const [closed] = yield* database.query(
      (db) =>
        db
          .update(situations)
          .set({ resolvedAt: at, escalationDueAt: null })
          .where(and(eq(situations.id, row.id), isNull(situations.resolvedAt)))
          .returning(),
      "situations.resolve",
    )

    if (closed === undefined) return false

    yield* publish(scope.principal.userAccountId, closed, "resolved", at, [])

    return true
  })

  /** Brings an open situation up to its finding; false when nothing changed. */
  const updateOne = Effect.fn("SituationsService.updateOne")(function* (
    scope: Scope,
    existing: Row,
    finding: Finding,
    at: Date,
    serviceHours: ServiceHours,
    owners: ReadonlyArray<string>,
  ) {
    const { ownerId } = existing

    if (ownerId !== null && !owners.includes(ownerId)) {
      return yield* database.withTransaction(
        returnOne(scope, { ...existing, ownerId }, finding, at, serviceHours, owners),
        "situations.return",
      )
    }

    if (existing.severity !== finding.severity) {
      return yield* database.withTransaction(
        reviseOne(scope, existing, finding, at, serviceHours),
        "situations.revise",
      )
    }

    // A situation opened before its run was scheduled gets its job now.
    yield* scheduleEscalation(existing)

    return false
  })

  const detectType = Effect.fn("SituationsService.detectType")(function* (
    scope: Scope,
    type: SituationType,
    found: Found,
    at: Date,
    serviceHours: ServiceHours,
  ) {
    const open = yield* database.query(
      (db) =>
        db
          .select()
          .from(situations)
          .where(
            and(
              eq(situations.tenantId, scope.tenantId),
              ofPlace(scope.legalEntityId),
              eq(situations.type, type),
              isNull(situations.resolvedAt),
            ),
          ),
      "situations.open",
    )

    const byKey = new Map(open.map((row) => [row.subjectId, row]))

    const owners = open.some(({ ownerId }) => ownerId !== null)
      ? yield* holdersOf(scope.tenantId, scope.legalEntityId, SituationsCapabilities.flowOwn)
      : []

    let opened = 0
    let updated = 0
    let resolved = 0

    for (const [subjectId, finding] of found) {
      const existing = byKey.get(subjectId)

      if (existing === undefined) {
        const opening = openOne(scope, type, subjectId, finding, at, serviceHours)

        if (yield* database.withTransaction(opening, "situations.open")) opened += 1
      } else if (yield* updateOne(scope, existing, finding, at, serviceHours, owners)) {
        updated += 1
      }
    }

    for (const row of open) {
      if (!found.has(row.subjectId) && (yield* closeOne(scope, row, at))) resolved += 1
    }

    return { type, status: "ran" as const, opened, updated, resolved }
  })

  type Detector = Pick<SituationSource, "type"> & {
    readonly read: (at: Date) => ReturnType<SituationSource["read"]>
  }

  /** The sources that look at a place, each ready to read it. */
  const detectorsOf = ({ legalEntityId, ...caller }: Scope) =>
    sources.flatMap((source): ReadonlyArray<Detector> => {
      const { type } = source

      if (isTenantSource(source)) {
        return legalEntityId === null
          ? [{ type, read: (at) => source.read({ ...caller, legalEntityId }, at) }]
          : []
      }

      return legalEntityId === null
        ? []
        : [{ type, read: (at) => source.read({ ...caller, legalEntityId }, at) }]
    })

  const detect = Effect.fn("SituationsService.detect")(function* (
    input: Schema.Codec.Encoded<typeof DetectInput>,
  ) {
    const decoded = yield* authorized(DetectInput, SituationsCapabilities.situationDetect)(input)
    const at = yield* instantOf(decoded.at)
    const serviceHours = yield* loadHours(decoded.tenantId, decoded.legalEntityId)

    const scope: Scope = {
      principal: decoded.principal,
      tenantId: decoded.tenantId,
      legalEntityId: decoded.legalEntityId,
    }

    // An owner that denies the caller leaves its type untouched: with no read, nothing is known.
    const run = (type: SituationType, read: ReturnType<SituationSource["read"]>) =>
      read.pipe(
        Effect.flatMap((found) => detectType(scope, type, found, at, serviceHours)),
        Effect.catchTag("AuthorizationDenied", () =>
          Effect.succeed({
            type,
            status: "denied" as const,
            opened: 0,
            updated: 0,
            resolved: 0,
          }),
        ),
      )

    const outcomes = []

    for (const { type, read } of detectorsOf(scope)) {
      if (decoded.type === undefined || decoded.type === type) {
        outcomes.push(yield* run(type, read(at)))
      }
    }

    return {
      legalEntityId: decoded.legalEntityId,
      at: at.toISOString(),
      outcomes,
    } satisfies Detection
  })

  /** Raises one due situation a level and tells the role it now goes to; false if it moved first. */
  const escalateOne = Effect.fn("SituationsService.escalateOne")(function* (
    row: Row,
    serviceHours: ServiceHours,
    at: Date,
    principalId: string,
  ) {
    const step = nextEscalation(row.escalationLevel, row.escalationDueAt!, serviceHours)

    const [raised] = yield* database.query(
      (db) =>
        db
          .update(situations)
          .set({ escalationLevel: step.level, escalationDueAt: step.due })
          .where(
            and(
              eq(situations.id, row.id),
              eq(situations.escalationLevel, row.escalationLevel),
              isNull(situations.ownerId),
              isNull(situations.resolvedAt),
            ),
          )
          .returning(),
      "situations.escalation.raise",
    )

    // Someone else moved it first: nothing to publish, and the run stays a no-op.
    if (raised === undefined) return false

    const holders = yield* holdersOf(
      row.tenantId,
      row.legalEntityId,
      escalationCapability(step.level),
    )

    yield* publish(principalId, raised, "escalated", at, holders)
    yield* scheduleEscalation(raised)

    return true
  })

  const advanceSituation = Effect.fn("SituationsService.advanceSituation")(function* (
    input: Schema.Codec.Encoded<typeof AdvanceSituationInput>,
  ) {
    const decoded = yield* authorized(
      AdvanceSituationInput,
      SituationsCapabilities.situationDetect,
    )(input)

    const at = yield* instantOf(decoded.at)

    const [row] = yield* database.query(
      (db) =>
        db
          .select()
          .from(situations)
          .where(
            and(
              eq(situations.tenantId, decoded.tenantId),
              eq(situations.id, decoded.situationId),
              eq(situations.escalationLevel, decoded.level),
              isNull(situations.resolvedAt),
              isNull(situations.ownerId),
              lte(situations.escalationDueAt, at),
            ),
          ),
      "situations.escalation.one",
    )

    // Taken, resolved, already advanced, or moved to a later time: this step has nothing to do.
    if (row === undefined) return { escalated: false }

    const serviceHours = yield* loadHours(row.tenantId, row.legalEntityId)

    return {
      escalated: yield* database.withTransaction(
        escalateOne(row, serviceHours, at, decoded.principal.userAccountId),
        "situations.escalate",
      ),
    }
  })

  const advanceEscalations = Effect.fn("SituationsService.advanceEscalations")(function* (
    input: Schema.Codec.Encoded<typeof AdvanceInput>,
  ) {
    const decoded = yield* authorized(AdvanceInput, SituationsCapabilities.situationDetect)(input)
    const at = yield* instantOf(decoded.at)
    const serviceHours = yield* loadHours(decoded.tenantId, decoded.legalEntityId)
    let escalated = 0

    // A situation can be more than one step behind, so keep going while one is due.
    for (let pass = 0; pass < 2; pass += 1) {
      const due = yield* database.query(
        (db) =>
          db
            .select()
            .from(situations)
            .where(
              and(
                eq(situations.tenantId, decoded.tenantId),
                ofPlace(decoded.legalEntityId),
                isNull(situations.resolvedAt),
                isNull(situations.ownerId),
                lte(situations.escalationDueAt, at),
              ),
            )
            .orderBy(asc(situations.escalationDueAt))
            .limit(200),
        "situations.escalation.due",
      )

      if (due.length === 0) break

      for (const row of due) {
        const step = escalateOne(row, serviceHours, at, decoded.principal.userAccountId)

        if (yield* database.withTransaction(step, "situations.escalate")) escalated += 1
      }
    }

    return { legalEntityId: decoded.legalEntityId, at: at.toISOString(), escalated }
  })

  const list = Effect.fn("SituationsService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListSituationsInput>,
  ) {
    const { decoded, within, require } = yield* reaching(
      ListSituationsInput,
      SituationsCapabilities.situationRead,
    )(input)

    if (decoded.legalEntityId !== undefined) yield* require(decoded.legalEntityId)

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(situations)
          .where(
            and(
              eq(situations.tenantId, decoded.tenantId),
              within(situations.legalEntityId),
              decoded.legalEntityId === undefined
                ? undefined
                : eq(situations.legalEntityId, decoded.legalEntityId),
              decoded.type === undefined ? undefined : eq(situations.type, decoded.type),
              decoded.ownerId === undefined ? undefined : eq(situations.ownerId, decoded.ownerId),
              statusFilter(decoded.status),
            ),
          )
          .orderBy(desc(situations.detectedAt), desc(situations.id))
          .limit(decoded.limit ?? 100),
      "situations.list",
    )

    return rows.map(toSituation)
  })

  const suggestNextSteps = Effect.fn("SituationsService.suggestNextSteps")(function* (
    input: Schema.Codec.Encoded<typeof SuggestNextStepsInput>,
  ) {
    const { decoded, within } = yield* reaching(
      SuggestNextStepsInput,
      SituationsCapabilities.situationRead,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(situations)
          .where(
            and(
              eq(situations.tenantId, decoded.tenantId),
              inArray(situations.id, [...new Set(decoded.situationIds)]),
              within(situations.legalEntityId),
              isNull(situations.resolvedAt),
            ),
          )
          .orderBy(desc(situations.detectedAt), desc(situations.id)),
      "situations.next_steps",
    )

    // Seeing a suggestion needs the right to read its subject; a denial leaves it out.
    const mayRead = new Map<string, boolean>()

    const canRead = (capability: NextStepRule["readCapability"], legalEntityId: string | null) => {
      const key = `${legalEntityId}:${capability}`
      const known = mayRead.get(key)

      if (known !== undefined) return Effect.succeed(known)

      const { principal, tenantId } = decoded

      return authorization
        .authorize({ principal, tenantId, capability, ...inEntity(legalEntityId) })
        .pipe(
          Effect.as(true),
          Effect.catchTag("AuthorizationDenied", () => Effect.succeed(false)),
          Effect.tap((allowed) => Effect.sync(() => mayRead.set(key, allowed))),
        )
    }

    const steps: Array<NextStep> = []

    for (const situation of rows.map(toSituation)) {
      const step = nextStepOf(situation)

      if (step === null || !(yield* canRead(step.readCapability, situation.legalEntityId))) continue

      steps.push({
        situationId: situation.id,
        messageCode: step.messageCode,
        target: { type: step.targetType, id: step.targetId },
        basis: {
          type: situation.type,
          subjectType: situation.subjectType,
          subjectId: situation.subjectId,
          severity: situation.severity,
          detectedAt: situation.detectedAt,
        },
      })
    }

    return steps
  })

  const listAssignees = Effect.fn("SituationsService.listAssignees")(function* (
    input: Schema.Codec.Encoded<typeof ListAssigneesInput>,
  ) {
    const { decoded, require } = yield* reaching(
      ListAssigneesInput,
      SituationsCapabilities.situationAssign,
    )(input)

    const { tenantId, legalEntityId } = decoded

    if (legalEntityId !== undefined) yield* require(legalEntityId)

    return yield* holdersOf(tenantId, legalEntityId ?? null, SituationsCapabilities.flowOwn)
  })

  const assign = Effect.fn("SituationsService.assign")(function* (
    input: Schema.Codec.Encoded<typeof AssignSituationsInput>,
  ) {
    const { decoded, require } = yield* reaching(
      AssignSituationsInput,
      SituationsCapabilities.situationAssign,
    )(input)

    const ids = [...new Set(decoded.situationIds)]

    // One transaction: either every situation is taken or none is.
    return yield* database.withTransaction(
      Effect.gen(function* () {
        const found = yield* database.query(
          (db) =>
            db
              .select()
              .from(situations)
              .where(
                and(
                  eq(situations.tenantId, decoded.tenantId),
                  inArray(situations.id, ids),
                  isNull(situations.resolvedAt),
                ),
              )
              // One lock order, so two bulk assignments cannot deadlock.
              .orderBy(asc(situations.id))
              .for("update"),
          "situations.assign.lock",
        )

        const missing = ids.find((id) => !found.some((row) => row.id === id))

        if (missing !== undefined) {
          return yield* Effect.fail(
            new SituationNotFound({ tenantId: decoded.tenantId, situationId: missing }),
          )
        }

        // The person who assigns and the new owner both need their right in every entity it touches.
        for (const legalEntityId of new Set(found.map((row) => row.legalEntityId))) {
          yield* require(legalEntityId)

          const eligible = yield* holdersOf(
            decoded.tenantId,
            legalEntityId,
            SituationsCapabilities.flowOwn,
          )

          if (!eligible.includes(decoded.ownerId)) {
            return yield* Effect.fail(
              new OwnerNotEligible({ tenantId: decoded.tenantId, ownerId: decoded.ownerId }),
            )
          }
        }

        // Read under the lock: of two people who take it at once, the second is told.
        const owned = found.find((row) => row.ownerId !== null && row.ownerId !== decoded.ownerId)

        if (owned !== undefined && decoded.reassign !== true) {
          return yield* Effect.fail(
            new SituationAlreadyOwned({ tenantId: decoded.tenantId, situationId: owned.id }),
          )
        }

        // Taking a situation ends its escalation; its level stays as history.
        const taken = yield* database.query(
          (db) =>
            db
              .update(situations)
              .set({ ownerId: decoded.ownerId, escalationDueAt: null })
              .where(and(eq(situations.tenantId, decoded.tenantId), inArray(situations.id, ids)))
              .returning(),
          "situations.assign",
        )

        return taken.toSorted((left, right) => left.id.localeCompare(right.id)).map(toSituation)
      }),
      "situations.assign.atomic",
    )
  })

  const configureCalendar = Effect.fn("SituationsService.configureCalendar")(function* (
    input: Schema.Codec.Encoded<typeof ConfigureCalendarInput>,
  ) {
    const decoded = yield* authorizedIn(
      ConfigureCalendarInput,
      SituationsCapabilities.calendarConfigure,
    )(input)

    const weekdays = [...new Set(decoded.weekdays)].toSorted()

    if (weekdays.length === 0) {
      return yield* Effect.fail(
        new CalendarInvalid({
          tenantId: decoded.tenantId,
          reason: "at least one weekday must be a working day",
        }),
      )
    }

    yield* database.withTransaction(
      Effect.gen(function* () {
        yield* database.query(
          (db) =>
            db
              .insert(workingCalendars)
              .values({
                tenantId: decoded.tenantId,
                legalEntityId: decoded.legalEntityId,
                weekdays,
              })
              .onConflictDoUpdate({
                target: [workingCalendars.tenantId, workingCalendars.legalEntityId],
                set: { weekdays },
              }),
          "situations.calendar.set",
        )

        yield* database.query(
          (db) =>
            db
              .delete(nonWorkingDays)
              .where(
                and(
                  eq(nonWorkingDays.tenantId, decoded.tenantId),
                  eq(nonWorkingDays.legalEntityId, decoded.legalEntityId),
                ),
              ),
          "situations.calendar.clear",
        )

        if (decoded.nonWorkingDays.length > 0) {
          yield* database.query(
            (db) =>
              db
                .insert(nonWorkingDays)
                .values(
                  decoded.nonWorkingDays.map((entry) => ({
                    tenantId: decoded.tenantId,
                    legalEntityId: decoded.legalEntityId,
                    day: entry.day,
                    name: entry.name,
                  })),
                )
                .onConflictDoNothing(),
            "situations.calendar.days.insert",
          )
        }
      }),
      "situations.calendar.configure.atomic",
    )

    return yield* getCalendarOf(decoded.tenantId, decoded.legalEntityId)
  })

  const getCalendarOf = (tenantId: string, legalEntityId: string) =>
    hours.calendar({ tenantId, legalEntityId }).pipe(
      Effect.map((calendar): Schema.Schema.Type<typeof Calendar> => ({
        legalEntityId,
        weekdays: calendar.weekdays,
        nonWorkingDays: calendar.days,
      })),
    )

  const getCalendar = Effect.fn("SituationsService.getCalendar")(function* (
    input: Schema.Codec.Encoded<typeof GetCalendarInput>,
  ) {
    const decoded = yield* authorizedIn(
      GetCalendarInput,
      SituationsCapabilities.situationRead,
    )(input)

    return yield* getCalendarOf(decoded.tenantId, decoded.legalEntityId)
  })

  const getServiceHours = Effect.fn("SituationsService.getServiceHours")(function* (
    input: Schema.Codec.Encoded<typeof GetCalendarInput>,
  ) {
    return yield* hours.load(
      yield* authorizedIn(GetCalendarInput, SituationsCapabilities.situationRead)(input),
    )
  })

  const publishServiceHours = Effect.fn("SituationsService.publishServiceHours")(function* (
    input: Schema.Codec.Encoded<typeof PublishServiceHoursInput>,
  ) {
    return yield* hours.publish(
      yield* authorizedIn(
        PublishServiceHoursInput,
        SituationsCapabilities.calendarConfigure,
      )(input),
    )
  })

  const detectionTimes = Effect.fn("SituationsService.detectionTimes")(function* (
    input: Schema.Codec.Encoded<typeof DetectionTimesInput>,
  ) {
    const { decoded, require } = yield* reaching(
      DetectionTimesInput,
      SituationsCapabilities.situationRead,
    )(input)

    const legalEntityId = decoded.legalEntityId ?? null
    yield* require(legalEntityId)

    const types: ReadonlyArray<SituationType> =
      legalEntityId === null ? TenantSituationTypes : LegalEntitySituationTypes

    return yield* Effect.forEach(types, (type) =>
      jobTimes
        .read({
          tenantId: decoded.tenantId,
          jobType: ProcessSituationJobTypes.detect,
          keyPrefix: detectorKey(type, legalEntityId),
        })
        .pipe(
          Effect.map((times) => ({
            type,
            lastRunAt: times.lastCompletedAt,
            nextRunAt: times.nextScheduledAt,
          })),
        ),
    )
  })

  const follow = Effect.fn("SituationsService.follow")(function* (
    input: Schema.Codec.Encoded<typeof FollowInput>,
  ) {
    // Reading situations of one entity is enough: each event is delivered only to who reads its own.
    const { decoded } = yield* reaching(
      FollowInput,
      SituationsCapabilities.situationRead,
    )(input).pipe(
      Effect.catchTag("AuthorizationDenied", () =>
        Effect.fail(
          new FollowNotAllowed({
            // SAFETY: the input failed authorization, so it was at least an object with a tenant.
            tenantId: (input as { tenantId: string }).tenantId,
            reason: "following needs the right to read situations",
          }),
        ),
      ),
    )

    const [created] = yield* database.query(
      (db) =>
        db
          .insert(situationFollows)
          .values({
            tenantId: decoded.tenantId,
            userId: decoded.principal.userAccountId,
            flowType: decoded.flowType ?? null,
            subjectType: decoded.subjectType ?? null,
            subjectId: decoded.subjectId ?? null,
          })
          .onConflictDoNothing()
          .returning(),
      "situations.follow",
    )

    const row =
      created ??
      (yield* database.query(
        (db) =>
          db
            .select()
            .from(situationFollows)
            .where(
              and(
                eq(situationFollows.tenantId, decoded.tenantId),
                eq(situationFollows.userId, decoded.principal.userAccountId),
                decoded.flowType === undefined
                  ? and(
                      eq(situationFollows.subjectType, decoded.subjectType!),
                      eq(situationFollows.subjectId, decoded.subjectId!),
                    )
                  : eq(situationFollows.flowType, decoded.flowType),
              ),
            ),
        "situations.follow.existing",
      ))[0]!

    return toFollow(row)
  })

  const toFollow = (row: typeof situationFollows.$inferSelect): Follow => ({
    id: row.id,
    userId: row.userId,
    // SAFETY: the flow type column is written only from a decoded flow.
    flowType: row.flowType as Follow["flowType"],
    subjectType: row.subjectType,
    subjectId: row.subjectId,
  })

  const unfollow = Effect.fn("SituationsService.unfollow")(function* (
    input: Schema.Codec.Encoded<typeof UnfollowInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(UnfollowInput)(input)

    const removed = yield* database.query(
      (db) =>
        db
          .delete(situationFollows)
          .where(
            and(
              eq(situationFollows.tenantId, decoded.tenantId),
              eq(situationFollows.id, decoded.followId),
              eq(situationFollows.userId, decoded.principal.userAccountId),
            ),
          )
          .returning({ id: situationFollows.id }),
      "situations.unfollow",
    )

    if (removed.length === 0) {
      return yield* Effect.fail(
        new FollowNotFound({ tenantId: decoded.tenantId, followId: decoded.followId }),
      )
    }
  })

  const listFollows = Effect.fn("SituationsService.listFollows")(function* (
    input: Schema.Codec.Encoded<typeof ListFollowsInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ListFollowsInput)(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(situationFollows)
          .where(
            and(
              eq(situationFollows.tenantId, decoded.tenantId),
              eq(situationFollows.userId, decoded.principal.userAccountId),
            ),
          )
          .orderBy(asc(situationFollows.createdAt), asc(situationFollows.id)),
      "situations.follows.list",
    )

    return rows.map(toFollow)
  })

  const toItem = ({
    item: row,
    situation,
  }: {
    readonly item: typeof situationInbox.$inferSelect
    readonly situation: Pick<typeof situations.$inferSelect, "type" | "subjectType" | "subjectId">
  }): InboxItem => ({
    id: row.id,
    situationId: row.situationId,
    // SAFETY: the type column is constrained to the detected types.
    situationType: situation.type as SituationType,
    subjectType: situation.subjectType,
    subjectId: situation.subjectId,
    // SAFETY: the kind column is constrained to the three event kinds.
    kind: row.kind as InboxItem["kind"],
    severity: row.severity,
    escalationLevel: row.escalationLevel,
    createdAt: row.createdAt.toISOString(),
    readAt: row.readAt?.toISOString() ?? null,
  })

  const listInbox = Effect.fn("SituationsService.listInbox")(function* (
    input: Schema.Codec.Encoded<typeof ListInboxInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ListInboxInput)(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            item: situationInbox,
            situation: {
              type: situations.type,
              subjectType: situations.subjectType,
              subjectId: situations.subjectId,
            },
          })
          .from(situationInbox)
          .innerJoin(
            situations,
            and(
              eq(situations.tenantId, situationInbox.tenantId),
              eq(situations.id, situationInbox.situationId),
            ),
          )
          .where(
            and(
              eq(situationInbox.tenantId, decoded.tenantId),
              eq(situationInbox.userId, decoded.principal.userAccountId),
              decoded.unreadOnly === true ? isNull(situationInbox.readAt) : undefined,
            ),
          )
          .orderBy(desc(situationInbox.createdAt), desc(situationInbox.id))
          .limit(200),
      "situations.inbox.list",
    )

    return rows.map(toItem)
  })

  const markRead = Effect.fn("SituationsService.markRead")(function* (
    input: Schema.Codec.Encoded<typeof MarkReadInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(MarkReadInput)(input)

    const done = yield* database.query(
      (db) =>
        db
          .update(situationInbox)
          .set({ readAt: new Date() })
          .where(
            and(
              eq(situationInbox.tenantId, decoded.tenantId),
              eq(situationInbox.userId, decoded.principal.userAccountId),
              inArray(situationInbox.id, [...decoded.itemIds]),
              isNull(situationInbox.readAt),
            ),
          )
          .returning({ id: situationInbox.id }),
      "situations.inbox.read",
    )

    return done.length
  })

  return {
    detect,
    advanceEscalations,
    advanceSituation,
    list,
    suggestNextSteps,
    listAssignees,
    assign,
    configureCalendar,
    getCalendar,
    getServiceHours,
    publishServiceHours,
    detectionTimes,
    follow,
    unfollow,
    listFollows,
    listInbox,
    markRead,
  } satisfies SituationsService
})

export const SituationsLive = Layer.effect(SituationsService, makeSituationsService)
