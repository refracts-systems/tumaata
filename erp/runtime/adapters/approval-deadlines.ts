import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { ApprovalDeadlines } from "../../../framework/modules/approvals/mod.ts"
import {
  defaultHours,
  defaultWeekdays,
  WorkingCalendar,
  workingDaysAfter,
} from "../../modules/situations/mod.ts"

/** A step is due by the working hours of the document's legal entity; without one, Monday to Friday. */
export const ApprovalDeadlinesLive = Layer.effect(
  ApprovalDeadlines,
  Effect.map(WorkingCalendar, ({ hoursOf }) => ({
    dueAfter: ({ tenantId, legalEntityId, from, workingDays }) =>
      (legalEntityId === null
        ? Effect.succeed(defaultHours(defaultWeekdays, []))
        : hoursOf({ tenantId, legalEntityId })
      ).pipe(Effect.map((hours) => workingDaysAfter(hours, from, workingDays))),
  })),
)
