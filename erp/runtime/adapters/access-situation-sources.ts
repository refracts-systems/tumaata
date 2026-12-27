import * as Effect from "effect/Effect"

import {
  AccessRequestService,
  AccessReviewService,
  AuthorizationCapabilities,
  type DutyConflict,
  DutyRuleService,
  EmergencyAccessService,
  EmergencySignInService,
  SignInHistoryService,
  UpkeepService,
} from "../../../framework/modules/authorization/mod.ts"
import {
  contributeSituations,
  type Finding,
  type Found,
  type SituationScope,
  type SituationSource,
} from "../../modules/situations/mod.ts"

const dayMillis = 86_400_000

/** The day (UTC) that is this many days after an instant, like the end dates it is compared with. */
const dayAfter = (at: Date, days: number) =>
  new Date(at.getTime() + days * dayMillis).toISOString().slice(0, 10)

/** How long before an exception ends its owner is told, so that there is time to decide. */
const exceptionNoticeDays = 7

/** How long before the last day of a review the managers who have not answered are told. */
const reviewNoticeDays = 3

/** A review this late is no longer a matter of days. */
const lateReviewDays = 30

/** A request this old keeps somebody from their work. */
const lateRequestDays = 3

/** The exception a conflict rests on, or rested on: the one that lasts longest. */
const endingException = ({ open, exceptions }: DutyConflict, at: Date) => {
  const last = exceptions.toSorted((a, b) => b.validTo.localeCompare(a.validTo))[0]

  if (last === undefined) return undefined

  if (open) return { ...last, severity: "high" as const }

  return last.validTo <= dayAfter(at, exceptionNoticeDays)
    ? { ...last, severity: "medium" as const }
    : undefined
}

const makeAccessSituations = Effect.gen(function* () {
  const duties = yield* DutyRuleService
  const reviews = yield* AccessReviewService
  const requests = yield* AccessRequestService
  const emergencyAccess = yield* EmergencyAccessService
  const emergencies = yield* EmergencySignInService
  const signIns = yield* SignInHistoryService
  const upkeep = yield* UpkeepService

  const exceptions = Effect.fnUntraced(function* (scope: SituationScope<null>, at: Date) {
    const conflicts = yield* duties.conflicts(scope)

    return new Map(
      conflicts.flatMap((conflict) => {
        const ending = endingException(conflict, at)

        return ending === undefined
          ? []
          : [
              [
                ending.id,
                {
                  subjectType: "authorization.duty_exception",
                  severity: ending.severity,
                  tell: [ending.owner],
                },
              ],
            ]
      }),
    ) satisfies Found
  })

  const due = Effect.fnUntraced(function* (scope: SituationScope<null>, at: Date) {
    const { nextOn, reviews: held } = yield* reviews.list(scope)
    const underway = held.some(({ closedAt }) => closedAt === null)

    // The first review is a choice; from then on the tenant has said how often.
    if (underway || nextOn === null || nextOn > dayAfter(at, 0)) return new Map() satisfies Found

    return new Map([
      [
        scope.tenantId,
        {
          subjectType: "authorization.access_reviews",
          severity: nextOn < dayAfter(at, -lateReviewDays) ? "high" : "medium",
          notify: AuthorizationCapabilities.accessReviewOpen,
        },
      ],
    ]) satisfies Found
  })

  /** The managers who still have something to answer. */
  const waitingFor = (review: Parameters<typeof reviews.items>[0]) =>
    reviews.items(review).pipe(
      Effect.map((items) =>
        items.flatMap(({ state, reviewerId }) =>
          state === "waiting" && reviewerId !== null ? [reviewerId] : [],
        ),
      ),
      // Read a moment ago, so it can only be gone now; the next run sees that.
      Effect.catchTag("AccessReviewNotFound", () => Effect.succeed([])),
    )

  const unanswered = Effect.fnUntraced(function* (scope: SituationScope<null>, at: Date) {
    const open = (yield* reviews.list(scope)).reviews.filter(
      ({ closedAt, items, dueOn }) =>
        closedAt === null && items.unanswered > 0 && dueOn <= dayAfter(at, reviewNoticeDays),
    )

    const found = new Map<string, Finding>()

    for (const { id: reviewId, dueOn } of open) {
      const subjectType = "authorization.access_review"

      // After the last day only an administrator can answer.
      if (dueOn < dayAfter(at, 0)) {
        const notify = AuthorizationCapabilities.accessReviewDecide
        found.set(reviewId, { subjectType, severity: "high", notify })
      } else {
        const tell = yield* waitingFor({ ...scope, reviewId })
        found.set(reviewId, { subjectType, severity: "medium", tell })
      }
    }

    return found satisfies Found
  })

  /** Whoever may answer is told at once, and again when the person still waits after some days. */
  const asked = Effect.fnUntraced(function* (scope: SituationScope<null>, at: Date) {
    const late = dayAfter(at, -lateRequestDays)

    return new Map(
      (yield* requests.waiting(scope))
        .filter(({ emergencyHours }) => emergencyHours === null)
        .map(({ id, askedAt }) => [
          id,
          {
            subjectType: "authorization.access_request",
            severity: askedAt.slice(0, 10) <= late ? "high" : "medium",
            notify: AuthorizationCapabilities.roleAssign,
          },
        ]),
    ) satisfies Found
  })

  const askedInEmergency = Effect.fnUntraced(function* (scope: SituationScope<null>) {
    return new Map(
      (yield* requests.waiting(scope))
        .filter(({ emergencyHours }) => emergencyHours !== null)
        .map(({ id }) => [
          id,
          {
            subjectType: "authorization.access_request",
            severity: "high",
            notify: AuthorizationCapabilities.emergencyGrant,
          },
        ]),
    ) satisfies Found
  })

  /** Whoever looks back is told when it ended, and again when nobody did after some days. */
  const endedAccess = Effect.fnUntraced(function* (scope: SituationScope<null>, at: Date) {
    const ended = yield* emergencyAccess.list({ ...scope, toReview: true, limit: 200 })
    const late = dayAfter(at, -lateRequestDays)

    return new Map(
      ended.map(({ grant }) => [
        grant.id,
        {
          subjectType: "authorization.emergency_access",
          severity: grant.grantedAt.slice(0, 10) <= late ? "high" : "medium",
          notify: AuthorizationCapabilities.emergencyReview,
        },
      ]),
    ) satisfies Found
  })

  /** The security contacts, and the person whose account it was, until somebody looked back at it. */
  const signedIn = Effect.fnUntraced(function* (scope: SituationScope<null>) {
    const waiting = yield* emergencies.list({ ...scope, toReview: true, limit: 200 })

    return new Map(
      waiting.map(({ id, userAccountId }) => [
        id,
        {
          subjectType: "authorization.emergency_sign_in",
          severity: "high",
          notify: AuthorizationCapabilities.emergencySignInReview,
          tell: [userAccountId],
        },
      ]),
    ) satisfies Found
  })

  /** Somebody may be guessing passwords; it stays for a day, so that a short attack is not missed. */
  const failures = Effect.fnUntraced(function* (scope: SituationScope<null>, at: Date) {
    if (!(yield* signIns.hasFailureSpike(scope, at))) return new Map() satisfies Found

    return new Map([
      [
        scope.tenantId,
        {
          subjectType: "authorization.sign_in_history",
          severity: "high",
          notify: AuthorizationCapabilities.signInHistoryRead,
        },
      ],
    ]) satisfies Found
  })

  /** A flaw or an old secret is told until the daily check finds it gone. */
  const care = Effect.fnUntraced(function* (scope: SituationScope<null>, at: Date) {
    const { checks } = yield* upkeep.read(scope, at)

    return new Map(
      checks
        .filter(({ state, stale }) => state !== "fine" || stale)
        .map(({ id, state }) => [
          id,
          {
            subjectType: "authorization.upkeep_check",
            severity: state === "now" ? "high" : "medium",
            notify: AuthorizationCapabilities.upkeepRead,
          },
        ]),
    ) satisfies Found
  })

  const sources: ReadonlyArray<SituationSource> = [
    { type: "duty_exception_ending", read: exceptions },
    { type: "access_review_due", read: due },
    { type: "access_review_unanswered", read: unanswered },
    { type: "access_request_waiting", read: asked },
    { type: "emergency_access_asked", read: askedInEmergency },
    { type: "emergency_access_ended", read: endedAccess },
    { type: "emergency_sign_in", read: signedIn },
    { type: "sign_in_failures", read: failures },
    { type: "upkeep_due", read: care },
  ]

  return sources
})

/**
 * What access asks of people (ADR-0199): an exception whose end nobody handled, a review that is due or
 * unanswered, a request that waits (ADR-0223), emergency access asked for or not looked back at
 * (ADR-0245), an emergency sign-in that nobody looked back at
 * (ADR-0239), many failed sign-ins (ADR-0242), and the upkeep of the sign-in system (ADR-0243).
 * Authorization is a framework module and knows no Situations, so the application reads it.
 */
export const AccessSituationSourcesLive = contributeSituations(makeAccessSituations)
