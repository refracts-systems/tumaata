import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  contributeSituations,
  type Finding,
  type Found,
  type SituationScope,
  type SituationSource,
  WorkingCalendar,
} from "../../../erp/modules/situations/mod.ts"
import { calendarDateIn, Database, Uuid } from "../../../framework/foundation/mod.ts"
import { Principal } from "../../../framework/modules/auth/mod.ts"
import {
  AuthorizationService,
  legalEntityCommand,
} from "../../../framework/modules/authorization/mod.ts"
import { HelpdeskCapabilities } from "./capabilities.ts"
import { runningClocks } from "./clocks.ts"
import { usedAllowances } from "./ticket-time.ts"
import type { ClockMetric } from "./contract.ts"

/** Four fifths of the time an agreement includes is a warning, and all of it is high (ADR-0233). */
const allowanceSeverity = (
  usedMinutes: number,
  included: number,
): Finding["severity"] | undefined => {
  if (usedMinutes >= included) return "high"

  return usedMinutes * 5 >= included * 4 ? "medium" : undefined
}

const ScopeInput = Schema.Struct({ principal: Principal, tenantId: Uuid, legalEntityId: Uuid })

const deadlines = [
  { from: 100, severity: "high" },
  { from: 75, severity: "medium" },
  { from: 50, severity: "low" },
] as const

/** Half of a promise is a first look, three quarters a warning, and all of it is late (ADR-0198). */
export const deadlineSeverity = (usedPercent: number) =>
  deadlines.find(({ from }) => usedPercent >= from)?.severity

const makeTicketSituations = Effect.gen(function* () {
  const authorization = yield* AuthorizationService
  const authorized = legalEntityCommand(authorization)
  const database = yield* Database
  const calendar = yield* WorkingCalendar

  const read = (metric: ClockMetric) =>
    Effect.fnUntraced(function* (scope: SituationScope<string>, at: Date) {
      const entity = yield* authorized(ScopeInput, HelpdeskCapabilities.ticketRead)(scope)
      const running = yield* runningClocks(database, entity, metric, at)

      const agents = yield* authorization.listCapabilityHolders({
        tenantId: entity.tenantId,
        legalEntityId: entity.legalEntityId,
        capability: HelpdeskCapabilities.ticketResolve,
      })

      return new Map(
        running.flatMap(({ ticketId, assignee, usedPercent }) => {
          const severity = usedPercent === null ? undefined : deadlineSeverity(usedPercent)

          if (severity === undefined) return []

          // Whoever can no longer work on it is not told, but who can give it to somebody else.
          const told =
            assignee === null || !agents.includes(assignee)
              ? { notify: HelpdeskCapabilities.ticketAssign }
              : { tell: [assignee] }

          return [[ticketId, { subjectType: "helpdesk.ticket", severity, ...told }]]
        }),
      ) satisfies Found
    })

  const allowances = Effect.fnUntraced(function* (scope: SituationScope<string>, at: Date) {
    const entity = yield* authorized(ScopeInput, HelpdeskCapabilities.ticketRead)(scope)
    const { timeZone } = yield* calendar.hoursOf(entity)
    const used = yield* usedAllowances(database, entity, calendarDateIn(timeZone, at.getTime())!)

    return new Map(
      used.flatMap(({ agreementId, usedMinutes, included }) => {
        const severity = allowanceSeverity(usedMinutes, included)

        return severity === undefined
          ? []
          : [
              [
                agreementId,
                {
                  subjectType: "helpdesk.service_agreement",
                  severity,
                  notify: HelpdeskCapabilities.serviceAgreementConfigure,
                },
              ],
            ]
      }),
    ) satisfies Found
  })

  const sources: ReadonlyArray<SituationSource> = [
    { type: "ticket_response_deadline", read: read("first_response") },
    { type: "ticket_resolution_deadline", read: read("resolution") },
    { type: "allowance_used", read: allowances },
  ]

  return sources
})

/**
 * Tickets whose promise is half used or more, for the person who works on them, and agreements whose
 * included time is nearly used.
 */
export const TicketSituationSourcesLive = contributeSituations(makeTicketSituations)
