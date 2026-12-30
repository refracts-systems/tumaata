import { and, asc, eq, gte, inArray, isNull, lt, lte, type SQL } from "drizzle-orm"
import type { AnyPgColumn } from "drizzle-orm/pg-core"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  approvalDelegations,
  approvalRequests,
  approvalRequestSteps,
  approvalStepAgreements,
} from "../../../../db/schema/approvals.ts"
import { calendarDateIn, type DatabaseService } from "../../../foundation/mod.ts"
import { type AuthorizationServiceContract, reachingCommand } from "../../authorization/mod.ts"
import { type Approvers, stepKey, type StepRow } from "./approvers.ts"
import { ApprovalCapabilities } from "./capabilities.ts"
import { type ApprovalRequest, type PersonDay, PersonDayInput } from "./contract.ts"
import { isOpen, type Questions } from "./questions.ts"

type RequestRow = typeof approvalRequests.$inferSelect

/** The requests of the legal entities the person may read; undefined reads all of them. */
type Readable = SQL | undefined

const dayMillis = 86_400_000
const scannedRequests = 500
const shownRequests = 100

/** The parts of the approval service that this view shares with deciding, so the two agree. */
type Shared<Failure> = {
  readonly today: Effect.Effect<string>
  readonly stepsOf: (
    tenantId: string,
    requestIds: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<StepRow>, Failure>
  readonly withSteps: (
    rows: ReadonlyArray<RequestRow>,
  ) => Effect.Effect<ReadonlyArray<ApprovalRequest>, Failure>
  readonly questionsOf: Questions["of"]
  /** Whether separation of duties or distinct approvers would refuse this decision. */
  readonly refuses: (
    row: RequestRow,
    steps: ReadonlyArray<StepRow>,
    decider: string,
    onBehalfOf: string | null,
    tookPart: ReadonlyArray<string>,
  ) => boolean
  /** Whether nothing used what this person decided. */
  readonly canTakeBack: (row: RequestRow, steps: ReadonlyArray<StepRow>, person: string) => boolean
}

export const makePersonDay = <Failure>(
  database: DatabaseService,
  authorization: AuthorizationServiceContract,
  approvers: Approvers,
  shared: Shared<Failure>,
) => {
  const decidedOn = Effect.fnUntraced(function* (
    tenantId: string,
    person: string,
    date: string,
    timeZone: string,
    readable: Readable,
  ) {
    // No zone is more than a day from UTC, so the query reads around the date and the zone decides.
    const utcDay = Date.parse(`${date}T00:00:00.000Z`)

    const around = (column: AnyPgColumn) =>
      and(gte(column, new Date(utcDay - dayMillis)), lt(column, new Date(utcDay + 2 * dayMillis)))

    const decided = yield* database.query(
      (db) =>
        db
          .select()
          .from(approvalRequestSteps)
          .where(
            and(
              eq(approvalRequestSteps.tenantId, tenantId),
              eq(approvalRequestSteps.decidedBy, person),
              around(approvalRequestSteps.decidedAt),
            ),
          ),
      "approvals.person_day.decided",
    )

    const agreed = yield* database.query(
      (db) =>
        db
          .select()
          .from(approvalStepAgreements)
          .where(
            and(
              eq(approvalStepAgreements.tenantId, tenantId),
              eq(approvalStepAgreements.decidedBy, person),
              around(approvalStepAgreements.createdAt),
            ),
          ),
      "approvals.person_day.agreed",
    )

    // The last agreement also decides its step, so the two can name the same one.
    const steps = [
      ...new Map(
        [...agreed.map((row) => ({ ...row, decidedAt: row.createdAt })), ...decided].map(
          ({ requestId, stepNumber, decidedAt }) => [
            stepKey({ requestId, stepNumber }),
            { requestId, stepNumber, decidedAt: decidedAt!.getTime() },
          ],
        ),
      ).values(),
    ]
      .filter(({ decidedAt }) => calendarDateIn(timeZone, decidedAt) === date)
      .toSorted((a, b) => b.decidedAt - a.decidedAt || b.requestId.localeCompare(a.requestId))

    if (steps.length === 0) return []

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(approvalRequests)
          .where(
            and(
              eq(approvalRequests.tenantId, tenantId),
              inArray(
                approvalRequests.id,
                steps.map((step) => step.requestId),
              ),
              readable,
            ),
          ),
      "approvals.person_day.requests",
    )

    const requests = new Map(
      (yield* shared.withSteps(rows)).map((request) => [request.id, request]),
    )

    const stepsOf = Map.groupBy(
      yield* shared.stepsOf(tenantId, [...requests.keys()]),
      (step) => step.requestId,
    )

    const undoable = new Set(
      rows
        .filter((row) => shared.canTakeBack(row, stepsOf.get(row.id) ?? [], person))
        .map(({ id }) => id),
    )

    return steps.flatMap(({ requestId, stepNumber }) => {
      const request = requests.get(requestId)

      return request === undefined
        ? []
        : [{ stepNumber, request, canTakeBack: undoable.has(requestId) }]
    })
  })

  /** The pending requests whose next step the person could decide now, as `decide` would judge it. */
  const waitingFor = Effect.fnUntraced(function* (
    tenantId: string,
    person: string,
    readable: Readable,
  ) {
    const day = yield* shared.today

    const pending = yield* database.query(
      (db) =>
        db
          .select()
          .from(approvalRequests)
          .where(
            and(
              eq(approvalRequests.tenantId, tenantId),
              eq(approvalRequests.status, "pending"),
              readable,
            ),
          )
          .orderBy(asc(approvalRequests.createdAt), asc(approvalRequests.id))
          .limit(scannedRequests),
      "approvals.person_day.pending",
    )

    const delegations = yield* database.query(
      (db) =>
        db
          .select()
          .from(approvalDelegations)
          .where(
            and(
              eq(approvalDelegations.tenantId, tenantId),
              eq(approvalDelegations.delegate, person),
              isNull(approvalDelegations.revokedAt),
              lte(approvalDelegations.validFrom, day),
              gte(approvalDelegations.validTo, day),
            ),
          )
          .orderBy(asc(approvalDelegations.createdAt)),
      "approvals.person_day.delegations",
    )

    const ids = pending.map((row) => row.id)
    const steps = yield* shared.stepsOf(tenantId, ids)
    const byRequest = Map.groupBy(steps, (step) => step.requestId)
    const named = yield* approvers.approversOf(steps)
    const tookPart = yield* approvers.participants(tenantId, ids)

    const holders = yield* approvers.holdersOf(tenantId, steps)

    /** As `decide` does: for themselves when they can, otherwise for the first delegator who can. */
    const deciderOf = (step: StepRow) => {
      const members = named.get(stepKey(step))?.members

      const delegators = delegations.flatMap((delegation) =>
        delegation.capability === step.approverCapability ? [delegation.delegator] : [],
      )

      return [person, ...delegators].find(
        (candidate) =>
          holders(step).has(candidate) && (members === undefined || members.includes(candidate)),
      )
    }

    const asked = new Set(
      (yield* shared.questionsOf(tenantId, ids))
        .filter((question) => isOpen(question) && question.askedBy === person)
        .map(({ requestId }) => requestId),
    )

    const mine = pending.filter((row) => {
      const own = byRequest.get(row.id) ?? []
      const current = own.find((step) => step.status === "pending")
      const decider = current === undefined ? undefined : deciderOf(current)

      return (
        decider !== undefined &&
        !shared.refuses(
          row,
          own,
          person,
          decider === person ? null : decider,
          tookPart.get(row.id) ?? [],
        )
      )
    })

    const waiting = mine.filter(({ id }) => !asked.has(id))
    const waitingForAnswer = mine.filter(({ id }) => asked.has(id))

    return {
      waiting: yield* shared.withSteps(waiting.slice(0, shownRequests)),
      waitingForAnswer: yield* shared.withSteps(waitingForAnswer.slice(0, shownRequests)),
      moreWaiting: waiting.length > shownRequests || pending.length === scannedRequests,
    }
  })

  return Effect.fn("ApprovalService.personDay")(function* (
    input: Schema.Codec.Encoded<typeof PersonDayInput>,
  ) {
    const { decoded, within } = yield* reachingCommand(authorization)(
      PersonDayInput,
      ApprovalCapabilities.requestRead,
    )(input)

    const { principal, tenantId, date, timeZone } = decoded
    const readable = within(approvalRequests.legalEntityId)

    const person = principal.userAccountId
    const decided = yield* decidedOn(tenantId, person, date, timeZone, readable)

    return { date, decided, ...(yield* waitingFor(tenantId, person, readable)) } satisfies PersonDay
  })
}
