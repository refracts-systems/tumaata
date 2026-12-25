import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  contributeSituations,
  type Found,
  type SituationScope,
  type SituationSource,
} from "../../../erp/modules/situations/mod.ts"
import { Database, Uuid } from "../../../framework/foundation/mod.ts"
import { Principal } from "../../../framework/modules/auth/mod.ts"
import {
  AuthorizationService,
  legalEntityCommand,
} from "../../../framework/modules/authorization/mod.ts"
import { HelpdeskCapabilities } from "./capabilities.ts"
import { runningClocks } from "./clocks.ts"
import type { ClockMetric } from "./contract.ts"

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

  const sources: ReadonlyArray<SituationSource> = [
    { type: "ticket_response_deadline", read: read("first_response") },
    { type: "ticket_resolution_deadline", read: read("resolution") },
  ]

  return sources
})

/** Tickets whose promise is half used or more, for the person who works on them. */
export const TicketSituationSourcesLive = contributeSituations(makeTicketSituations)
