import * as Effect from "effect/Effect"

import {
  AccessReviewService,
  AuthorizationCapabilities,
  type DutyConflict,
  DutyRuleService,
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

  const sources: ReadonlyArray<SituationSource> = [
    { type: "duty_exception_ending", read: exceptions },
    { type: "access_review_due", read: due },
    { type: "access_review_unanswered", read: unanswered },
  ]

  return sources
})

/**
 * What access asks of people (ADR-0199): an exception whose end nobody handled, and a review that is due
 * or unanswered. Authorization is a framework module and knows no Situations, so the application reads it.
 */
export const AccessSituationSourcesLive = contributeSituations(makeAccessSituations)
