import * as Effect from "effect/Effect"

import {
  ApprovalCapabilities,
  ApprovalService,
} from "../../../../framework/modules/approvals/mod.ts"
import { Database } from "../../../../framework/foundation/mod.ts"
import { BillingService } from "../../billing/mod.ts"
import { SettlementService } from "../../settlement/mod.ts"
import { subtractWorkingDays } from "./calendar.ts"
import type { LoadedCalendar } from "./calendar-store.ts"
import { approvalSeverity, mismatchSeverity, receivableSeverity, type Severity } from "./rules.ts"
import type { Found, SituationScope, SituationSource } from "./sources.ts"
import { makeHoursStore } from "./working-calendar.ts"

const SLA_WORKING_DAYS = 2

/** A request is waiting past its SLA when it is older than two working days (ADR-0129). */
const waitingCutoff = (at: Date, calendar: LoadedCalendar) =>
  subtractWorkingDays(at, SLA_WORKING_DAYS, calendar.weekdays, calendar.nonWorkingDays)

/** The sources of the modules that Situations itself reads (ADR-0129). */
export const makeOwnerSources = Effect.gen(function* () {
  const approvals = yield* ApprovalService
  const billing = yield* BillingService
  const settlement = yield* SettlementService
  const hours = makeHoursStore(yield* Database)

  /** What each detector reads from its owner, as the subjects that need a situation. */
  const receivables = (scope: SituationScope<string>, at: Date) =>
    settlement
      .listOverdue({ ...scope, side: "receivable", asOf: at.toISOString().slice(0, 10) })
      .pipe(
        Effect.map(
          (items): Found =>
            new Map(
              items.map((item) => [
                item.invoiceId,
                { subjectType: "billing.document", severity: receivableSeverity(item.daysOverdue) },
              ]),
            ),
        ),
      )

  const mismatches = (scope: SituationScope<string>) =>
    Effect.gen(function* () {
      const bills = yield* billing.listBillMismatches(scope)
      const found = new Map<string, { subjectType: string; severity: Severity }>()

      for (const bill of bills) {
        const gap = bill.difference.replace(/^-/, "")

        const needsApproval = yield* approvals.isRequired({
          principal: scope.principal,
          tenantId: scope.tenantId,
          subjectType: "billing.supplier_bill_variance",
          amount: gap,
        })

        found.set(bill.invoiceId, {
          subjectType: "billing.document",
          severity: mismatchSeverity(needsApproval),
        })
      }

      // SAFETY: the map holds exactly the entries built above.
      return found as Found
    })

  const waitingApprovals = Effect.fnUntraced(function* (scope: SituationScope<string>, at: Date) {
    const calendar = yield* hours.calendar(scope)

    return yield* approvals
      .listWaiting({
        principal: scope.principal,
        tenantId: scope.tenantId,
        legalEntityId: scope.legalEntityId,
        olderThan: waitingCutoff(at, calendar).toISOString(),
      })
      .pipe(
        Effect.map(
          (items): Found =>
            new Map(
              items.map((item) => [
                item.requestId,
                item.noApprover
                  ? {
                      subjectType: "approvals.request",
                      // Waiting longer does not help, so its policy's owners are told (ADR-0174).
                      severity: "high",
                      notify: ApprovalCapabilities.policyConfigure,
                      tell: item.exceptionTeam,
                    }
                  : {
                      subjectType: "approvals.request",
                      severity: approvalSeverity(item.reachesLastStep),
                    },
              ]),
            ),
        ),
      )
  })

  const sources: ReadonlyArray<SituationSource> = [
    { type: "receivable_overdue", read: receivables },
    { type: "bill_mismatch", read: mismatches },
    { type: "approval_waiting", read: waitingApprovals },
  ]

  return sources
})
