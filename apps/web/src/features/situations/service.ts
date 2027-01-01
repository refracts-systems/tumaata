import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import {
  decodeInput,
  decodeResponse,
  mutationRequest,
  querySuffix,
  RequestFailure,
  requestJson,
} from "../../shared/api.ts"
import {
  NextStep,
  Situation,
  situationRoutes,
} from "../../shared/contracts/generated/situations.ts"
import { Uuid } from "../../shared/schemas.ts"

/** The most open situations read at once; next steps are suggested for as many. */
export const situationLimit = 100

const SituationList = Schema.Array(Situation).check(Schema.isMaxLength(situationLimit))
const NextStepList = Schema.Array(NextStep).check(Schema.isMaxLength(situationLimit))

export interface SituationWithStep {
  readonly situation: Situation
  /** Absent when the server suggests nothing, so no suggestion is drawn (ADR-0178). */
  readonly step: NextStep | undefined
}

export interface OpenSituations {
  readonly items: readonly SituationWithStep[]
  /** True when the read reached its limit, so older open situations may be missing. */
  readonly limited: boolean
}

const severityOrder = { high: 0, medium: 1, low: 2 } as const

/** Most severe first, then the longest open. */
export const byUrgency = (
  left: Pick<Situation, "severity" | "detectedAt">,
  right: Pick<Situation, "severity" | "detectedAt">,
) =>
  severityOrder[left.severity] - severityOrder[right.severity] ||
  Date.parse(left.detectedAt) - Date.parse(right.detectedAt)

const suggestNextSteps = (situationIds: readonly string[]) =>
  situationIds.length === 0
    ? Effect.succeed<readonly NextStep[]>([])
    : requestJson(situationRoutes.suggestNextSteps, "POST", { situationIds }).pipe(
        // The ids travel in a body, but this reads: a lost response has saved nothing.
        Effect.mapError((error) =>
          error.kind === "unknown-outcome" ? new RequestFailure({ kind: "network" }) : error,
        ),
        Effect.flatMap((body) => decodeResponse(NextStepList, body)),
      )

/**
 * The open situations that nobody has taken or that this person has, with the next step the server
 * suggests for each. Null when the person may not read situations.
 */
export const listOpenSituations = Effect.fn("Frontend.Situations.listOpen")(
  function* (userId: string) {
    const body = yield* requestJson(
      `${situationRoutes.list}${querySuffix({ status: "open", limit: situationLimit })}`,
    )

    const open = yield* decodeResponse(SituationList, body)

    const situations = open
      .filter(({ ownerId }) => ownerId === null || ownerId === userId)
      .toSorted(byUrgency)

    const steps = yield* suggestNextSteps(situations.map(({ id }) => id))
    const stepOf = new Map(steps.map((step) => [step.situationId, step]))

    return {
      items: situations.map((situation) => ({ situation, step: stepOf.get(situation.id) })),
      limited: open.length === situationLimit,
    } satisfies OpenSituations
  },
  Effect.catch((error) => (error.kind === "forbidden" ? Effect.succeed(null) : Effect.fail(error))),
)

/** "Take it" is the assign command, with the person as the owner. */
export const takeSituation = Effect.fn("Frontend.Situations.take")(function* (
  situationId: string,
  ownerId: string,
) {
  const decodedId = yield* decodeInput(Uuid, situationId)

  const body = yield* mutationRequest(situationRoutes.assign, {
    situationIds: [decodedId],
    ownerId,
  })

  return yield* decodeResponse(SituationList, body, "unknown-outcome")
})

export const takeFailureMessages = {
  OwnerNotEligible: "You cannot take situations because you do not own this flow.",
  SituationAlreadyOwned: "Someone else has already taken this situation. Reload the page.",
  SituationNotFound: "This situation is already resolved. Reload the page.",
} as const

/**
 * The screen a next step opens. A bill's price difference is shown on the bill itself, and a
 * request has no page of its own, so it opens the list where it is decided.
 */
export const targetHref = (target: NextStep["target"]): string | undefined => {
  switch (target.type) {
    case "billing.customer_invoice":
    case "billing.supplier_bill_variance":
      return `/billing/${encodeURIComponent(target.id)}`
    case "approvals.request":
      return "/approvals"
    default:
      return undefined
  }
}
