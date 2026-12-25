import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  type DatabaseFailure,
  FinancialMajorAmount,
  InstantString,
  TrimmedText,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import type { EventIdempotencyConflict } from "../../../../framework/modules/messaging/mod.ts"
import type {
  CalendarInvalid,
  ServiceHoursChanged,
  FollowNotAllowed,
  FollowNotFound,
  OwnerNotEligible,
  SituationAlreadyOwned,
  SituationNotFound,
} from "./errors.ts"
import { BusinessFlows, NextStepMessageCodes, SituationTypes } from "./rules.ts"
import { PublishedHours, type ServiceHours } from "./service-time.ts"

const ScopedInput = { principal: Principal, tenantId: Uuid }

export const SituationType = Schema.Literals(SituationTypes)

/**
 * A business flow a person can follow: it covers every situation type of it. Bookkeeping is not one,
 * because no detector looks at it yet.
 */
export const BusinessFlow = Schema.Literals(BusinessFlows)

export type BusinessFlow = Schema.Schema.Type<typeof BusinessFlow>

/** What a person follows as a flow: a business flow, or one situation type of it. */
export const FollowedFlow = Schema.Union([BusinessFlow, SituationType])

export const Severity = Schema.Literals(["low", "medium", "high"])

/** Something that needs a person, with its owner and how far it has escalated (ADR-0129). */
export const Situation = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  /** Null for a situation of the whole tenant, which only a tenant-wide reader sees. */
  legalEntityId: Schema.NullOr(Uuid),
  type: SituationType,
  /** The business flow whose followers are told. */
  flow: BusinessFlow,
  subjectType: Schema.String,
  subjectId: Uuid,
  severity: Severity,
  ownerId: Schema.NullOr(Schema.String),
  escalationLevel: Schema.Int,
  escalationDueAt: Schema.NullOr(InstantString),
  detectedAt: InstantString,
  resolvedAt: Schema.NullOr(InstantString),
})

export type Situation = Schema.Schema.Type<typeof Situation>

/** One legal entity, or null for the situations of the whole tenant. */
const Place = { legalEntityId: Schema.NullOr(Uuid) }

export const DetectInput = Schema.Struct({
  ...ScopedInput,
  ...Place,
  /** One detector job per type and place names its type; omitted, all of the place run. */
  type: Schema.optionalKey(SituationType),
  /** The instant to detect at; omitted, the database clock. */
  at: Schema.optionalKey(InstantString),
})

/** What a detection run did, per type; `denied` when an owner would not let this caller read. */
export const DetectionOutcome = Schema.Struct({
  type: SituationType,
  status: Schema.Literals(["ran", "denied"]),
  opened: Schema.Int,
  updated: Schema.Int,
  resolved: Schema.Int,
})

export const Detection = Schema.Struct({
  ...Place,
  at: InstantString,
  outcomes: Schema.Array(DetectionOutcome),
})

export type Detection = Schema.Schema.Type<typeof Detection>

export const AdvanceInput = Schema.Struct({
  ...ScopedInput,
  ...Place,
  at: Schema.optionalKey(InstantString),
})

export const Escalations = Schema.Struct({
  ...Place,
  at: InstantString,
  escalated: Schema.Int,
})

/** One escalation run step: the situation and the level it was at when the step was scheduled. */
export const AdvanceSituationInput = Schema.Struct({
  ...ScopedInput,
  situationId: Uuid,
  level: Schema.Int,
  at: Schema.optionalKey(InstantString),
})

export const ListSituationsInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Schema.optionalKey(Uuid),
  type: Schema.optionalKey(SituationType),
  ownerId: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.Literals(["open", "resolved"])),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
})

/** Who may own situations: of the entity named, or of every entity when none is named. */
export const ListAssigneesInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Schema.optionalKey(Uuid),
})

/**
 * All or nothing: up to 100 open situations to one owner, who holds the flow-owner capability in the
 * legal entity of each.
 */
export const AssignSituationsInput = Schema.Struct({
  ...ScopedInput,
  situationIds: Schema.Array(Uuid).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  ownerId: Schema.String.check(Schema.isPattern(/\S/)),
  /** Moves a situation away from its present owner. Without it, one that someone else owns fails. */
  reassign: Schema.optionalKey(Schema.Boolean),
})

/** The open situations to suggest a next step for, such as those a home screen shows. */
export const SuggestNextStepsInput = Schema.Struct({
  ...ScopedInput,
  situationIds: Schema.Array(Uuid).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
})

/**
 * Advice for one open situation, by fixed rules (ADR-0178): the screen to open and why. It is
 * never a fact and grants nothing; the owner of the target authorizes again when it is opened.
 * The client translates the message code; the basis is its parameters.
 */
export const NextStep = Schema.Struct({
  situationId: Uuid,
  messageCode: Schema.Literals(NextStepMessageCodes),
  target: Schema.Struct({ type: Schema.String, id: Uuid }),
  basis: Schema.Struct({
    type: SituationType,
    subjectType: Schema.String,
    subjectId: Uuid,
    severity: Severity,
    detectedAt: InstantString,
  }),
})

export type NextStep = Schema.Schema.Type<typeof NextStep>

export const ConfigureCalendarInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  /** 1 Monday to 7 Sunday. */
  weekdays: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 7 }))),
  nonWorkingDays: Schema.Array(Schema.Struct({ day: CalendarDate, name: TrimmedText(120) })),
})

export const Calendar = Schema.Struct({
  legalEntityId: Uuid,
  weekdays: Schema.Array(Schema.Int),
  nonWorkingDays: Schema.Array(Schema.Struct({ day: CalendarDate, name: Schema.String })),
})

/** Publishes the next version of the hours a legal entity promises service in. */
export const PublishServiceHoursInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  hours: PublishedHours,
})

export const GetCalendarInput = Schema.Struct({ ...ScopedInput, legalEntityId: Uuid })

/** A flow or one subject, never both. */
export const FollowInput = Schema.Struct({
  ...ScopedInput,
  flowType: Schema.optionalKey(FollowedFlow),
  subjectType: Schema.optionalKey(Schema.String),
  subjectId: Schema.optionalKey(Uuid),
}).check(
  Schema.makeFilter(
    (input) =>
      (input.flowType !== undefined &&
        input.subjectType === undefined &&
        input.subjectId === undefined) ||
      (input.flowType === undefined &&
        input.subjectType !== undefined &&
        input.subjectId !== undefined),
    { expected: "either a flow type, or a subject type with a subject id" },
  ),
)

export const Follow = Schema.Struct({
  id: Uuid,
  userId: Schema.String,
  flowType: Schema.NullOr(FollowedFlow),
  subjectType: Schema.NullOr(Schema.String),
  subjectId: Schema.NullOr(Uuid),
})

export type Follow = Schema.Schema.Type<typeof Follow>

export const UnfollowInput = Schema.Struct({ ...ScopedInput, followId: Uuid })

/** The detectors of one legal entity; without one, those of the whole tenant. */
export const DetectionTimesInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Schema.optionalKey(Uuid),
})

/**
 * When each detector last finished and runs next. Null when it never ran, or when no run waits: no
 * worker looks there, so an empty list of situations then proves nothing.
 */
export const DetectionTime = Schema.Struct({
  type: SituationType,
  lastRunAt: Schema.NullOr(InstantString),
  nextRunAt: Schema.NullOr(InstantString),
})

export type DetectionTime = Schema.Schema.Type<typeof DetectionTime>

/** The start of the job keys of one detector; the worker adds the window. */
export const detectorKey = (
  type: Schema.Schema.Type<typeof SituationType>,
  legalEntityId: string | null,
) => `${type}:${legalEntityId ?? "tenant"}:`

export const ListFollowsInput = Schema.Struct({ ...ScopedInput })

/**
 * A notification: what happened to which situation and what it is about. The subject is only its
 * type and id; its owner authorizes the caller again before showing more.
 */
export const InboxItem = Schema.Struct({
  id: Uuid,
  situationId: Uuid,
  situationType: SituationType,
  subjectType: Schema.String,
  subjectId: Uuid,
  kind: Schema.Literals(["opened", "raised", "escalated", "returned", "resolved"]),
  severity: Severity,
  escalationLevel: Schema.Int,
  createdAt: InstantString,
  readAt: Schema.NullOr(InstantString),
})

export type InboxItem = Schema.Schema.Type<typeof InboxItem>

export const ListInboxInput = Schema.Struct({
  ...ScopedInput,
  unreadOnly: Schema.optionalKey(Schema.Boolean),
})

export const MarkReadInput = Schema.Struct({
  ...ScopedInput,
  itemIds: Schema.Array(Uuid).check(Schema.isMinLength(1), Schema.isMaxLength(200)),
})

export const Amount = FinancialMajorAmount

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

type WriteFailure = CommonFailure | EventIdempotencyConflict

export interface SituationsService {
  /** Opens, updates, and resolves situations from the owners' facts. Idempotent. */
  readonly detect: (
    input: Schema.Codec.Encoded<typeof DetectInput>,
  ) => Effect.Effect<Detection, WriteFailure>
  /** Escalates untaken situations whose working-day due time has passed. Idempotent. */
  readonly advanceEscalations: (
    input: Schema.Codec.Encoded<typeof AdvanceInput>,
  ) => Effect.Effect<Schema.Schema.Type<typeof Escalations>, WriteFailure>
  /** Advances one situation's escalation if it is still due at that level. Idempotent. */
  readonly advanceSituation: (
    input: Schema.Codec.Encoded<typeof AdvanceSituationInput>,
  ) => Effect.Effect<{ readonly escalated: boolean }, WriteFailure>
  readonly list: (
    input: Schema.Codec.Encoded<typeof ListSituationsInput>,
  ) => Effect.Effect<ReadonlyArray<Situation>, CommonFailure>
  /**
   * The fixed next step of each listed open situation the caller may read, with its subject.
   * A situation without one, resolved, unknown, or whose subject the caller cannot read is left
   * out. Writes nothing; taking a situation is `assign`.
   */
  readonly suggestNextSteps: (
    input: Schema.Codec.Encoded<typeof SuggestNextStepsInput>,
  ) => Effect.Effect<ReadonlyArray<NextStep>, CommonFailure>
  /** Who may own a situation, by user account id; for whoever may assign one. */
  readonly listAssignees: (
    input: Schema.Codec.Encoded<typeof ListAssigneesInput>,
  ) => Effect.Effect<ReadonlyArray<string>, CommonFailure>
  readonly assign: (
    input: Schema.Codec.Encoded<typeof AssignSituationsInput>,
  ) => Effect.Effect<
    ReadonlyArray<Situation>,
    SituationNotFound | SituationAlreadyOwned | OwnerNotEligible | CommonFailure
  >
  readonly configureCalendar: (
    input: Schema.Codec.Encoded<typeof ConfigureCalendarInput>,
  ) => Effect.Effect<Schema.Schema.Type<typeof Calendar>, CalendarInvalid | CommonFailure>
  /**
   * The hours in force now, with the calendar's days off. Until some are published, a working day
   * of the calendar counts from midnight to midnight UTC.
   */
  readonly getServiceHours: (
    input: Schema.Codec.Encoded<typeof GetCalendarInput>,
  ) => Effect.Effect<ServiceHours, CommonFailure>
  /** A clock that already runs keeps the version it started with. */
  readonly publishServiceHours: (
    input: Schema.Codec.Encoded<typeof PublishServiceHoursInput>,
  ) => Effect.Effect<ServiceHours, ServiceHoursChanged | CommonFailure>
  readonly getCalendar: (
    input: Schema.Codec.Encoded<typeof GetCalendarInput>,
  ) => Effect.Effect<Schema.Schema.Type<typeof Calendar>, CommonFailure>
  readonly follow: (
    input: Schema.Codec.Encoded<typeof FollowInput>,
  ) => Effect.Effect<Follow, FollowNotAllowed | CommonFailure>
  readonly unfollow: (
    input: Schema.Codec.Encoded<typeof UnfollowInput>,
  ) => Effect.Effect<void, FollowNotFound | CommonFailure>
  readonly detectionTimes: (
    input: Schema.Codec.Encoded<typeof DetectionTimesInput>,
  ) => Effect.Effect<ReadonlyArray<DetectionTime>, CommonFailure>
  readonly listFollows: (
    input: Schema.Codec.Encoded<typeof ListFollowsInput>,
  ) => Effect.Effect<ReadonlyArray<Follow>, CommonFailure>
  readonly listInbox: (
    input: Schema.Codec.Encoded<typeof ListInboxInput>,
  ) => Effect.Effect<ReadonlyArray<InboxItem>, CommonFailure>
  readonly markRead: (
    input: Schema.Codec.Encoded<typeof MarkReadInput>,
  ) => Effect.Effect<number, CommonFailure>
}

export const SituationsService = Context.Service<SituationsService>("tumaata/SituationsService")
