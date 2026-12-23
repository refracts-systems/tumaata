import { addWorkingDays } from "./calendar.ts"

export type Severity = "low" | "medium" | "high"

export type CalendarDays = {
  readonly weekdays: ReadonlyArray<number>
  readonly nonWorkingDays: ReadonlySet<string>
}

/** The three situations detected from data that exists today (ADR-0129). */
export const SituationTypes = ["receivable_overdue", "bill_mismatch", "approval_waiting"] as const

export type SituationType = (typeof SituationTypes)[number]

/**
 * The one next step a person is offered for a situation (ADR-0178): the screen to open, the
 * capability needed to read what it opens, and the message code the client translates.
 */
export type NextStepRule = {
  readonly targetType: string
  readonly readCapability: "billing.document.read" | "approvals.request.read"
  readonly messageCode: NextStepMessageCode
}

/** The message codes of next steps; the client holds their text in each language (ADR-0144). */
export const NextStepMessageCodes = [
  "situations.next_step.open_overdue_invoice",
  "situations.next_step.open_bill_variance",
  "situations.next_step.open_waiting_request",
] as const

export type NextStepMessageCode = (typeof NextStepMessageCodes)[number]

/** Each situation type names its next step, or null for none, when the type is added. */
export const NextSteps = {
  receivable_overdue: {
    targetType: "billing.document",
    readCapability: "billing.document.read",
    messageCode: "situations.next_step.open_overdue_invoice",
  },
  bill_mismatch: {
    targetType: "billing.supplier_bill_variance",
    readCapability: "billing.document.read",
    messageCode: "situations.next_step.open_bill_variance",
  },
  approval_waiting: {
    targetType: "approvals.request",
    readCapability: "approvals.request.read",
    messageCode: "situations.next_step.open_waiting_request",
  },
} as const satisfies Record<SituationType, NextStepRule | null>

/**
 * The next step for one situation: it opens the situation's own subject, since each detector
 * names the document (or request) that the step's screen shows. Null when the type has none.
 */
export const nextStepOf = (
  situation: { readonly type: SituationType; readonly subjectId: string },
  rules: Record<SituationType, NextStepRule | null> = NextSteps,
) => {
  const rule = rules[situation.type]

  return rule === null ? null : { ...rule, targetId: situation.subjectId }
}

/** One to 30 days past due is medium, beyond that high. */
export const receivableSeverity = (daysOverdue: number): Severity =>
  daysOverdue > 30 ? "high" : "medium"

/** A bill that differs from what was received is medium, high when the gap needs an approval. */
export const mismatchSeverity = (gapNeedsApproval: boolean): Severity =>
  gapNeedsApproval ? "high" : "medium"

/** A request waiting past its SLA is medium, high when its amount is in the policy's last step. */
export const approvalSeverity = (reachesLastStep: boolean): Severity =>
  reachesLastStep ? "high" : "medium"

/** Working days before an untaken situation goes to the flow owner: one when high, else two. */
export const firstEscalationDays = (severity: Severity) => (severity === "high" ? 1 : 2)

/** Working days from the flow owner being told to the supervisor being told. */
export const secondEscalationDays = 2

/** When a situation first escalates, counted from when it was detected. */
export const firstEscalationDue = (severity: Severity, detectedAt: Date, calendar: CalendarDays) =>
  addWorkingDays(
    detectedAt,
    firstEscalationDays(severity),
    calendar.weekdays,
    calendar.nonWorkingDays,
  )

/**
 * What escalating a situation that is due does: the next level and when the next step falls due
 * (null after the last), counted from the instant it was due so a late run does not drift.
 */
export const nextEscalation = (level: number, due: Date, calendar: CalendarDays) =>
  level === 0
    ? {
        level: 1,
        due: addWorkingDays(due, secondEscalationDays, calendar.weekdays, calendar.nonWorkingDays),
      }
    : { level: 2, due: null }

/**
 * The business flow each situation type stops, for people who follow a flow. An approval waits in
 * Procure-to-Pay because only purchase orders and bill variances ask for one today; a new approval
 * subject of another flow has to be told apart here.
 */
export const flowOf = {
  receivable_overdue: "order_to_cash",
  bill_mismatch: "procure_to_pay",
  approval_waiting: "procure_to_pay",
} as const satisfies Record<SituationType, "order_to_cash" | "procure_to_pay">
