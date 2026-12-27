import type { CapabilityType } from "../../../../framework/modules/authorization/mod.ts"
import { type ServiceHours, workingDaysAfter } from "./service-time.ts"

export type Severity = "low" | "medium" | "high"

/** The situations of one legal entity: its documents, requests, and tickets (ADR-0129, ADR-0202). */
export const LegalEntitySituationTypes = [
  "receivable_overdue",
  "bill_mismatch",
  "approval_waiting",
  "ticket_response_deadline",
  "ticket_resolution_deadline",
  "payee_account_unconfirmed",
  "delivery_difference",
  "return_waiting",
  "payment_promise_broken",
  "delivery_late",
  "arrival_late",
  "lot_date_near",
  "allowance_used",
  "recall_quiet",
] as const

/** The situations of the whole tenant, such as who has access. */
export const TenantSituationTypes = [
  "duty_exception_ending",
  "access_review_due",
  "access_review_unanswered",
  "access_request_waiting",
  "emergency_access_asked",
  "emergency_access_ended",
  "emergency_sign_in",
  "sign_in_failures",
  "upkeep_due",
] as const

export const SituationTypes = [...LegalEntitySituationTypes, ...TenantSituationTypes] as const

export type LegalEntitySituationType = (typeof LegalEntitySituationTypes)[number]

export type TenantSituationType = (typeof TenantSituationTypes)[number]

export type SituationType = LegalEntitySituationType | TenantSituationType

const order: Readonly<Record<Severity, number>> = { low: 0, medium: 1, high: 2 }

/** Whether a situation got worse, so the people it concerns are told again. */
export const isWorse = (next: Severity, before: Severity) => order[next] > order[before]

/**
 * The one next step a person is offered for a situation (ADR-0178): the screen to open, the
 * capability needed to read what it opens, and the message code the client translates.
 */
export type NextStepRule = {
  readonly targetType: string
  readonly readCapability: CapabilityType
  readonly messageCode: NextStepMessageCode
}

/** The message codes of next steps; the client holds their text in each language (ADR-0144). */
export const NextStepMessageCodes = [
  "situations.next_step.open_overdue_invoice",
  "situations.next_step.open_bill_variance",
  "situations.next_step.open_waiting_request",
  "situations.next_step.open_ticket",
  "situations.next_step.open_duty_conflicts",
  "situations.next_step.open_access_reviews",
  "situations.next_step.open_payee_accounts",
  "situations.next_step.open_delivery_difference",
  "situations.next_step.open_customer_return",
  "situations.next_step.open_broken_promise",
  "situations.next_step.open_late_order",
  "situations.next_step.open_late_purchase",
  "situations.next_step.open_lots_near_date",
  "situations.next_step.open_agreement_use",
  "situations.next_step.open_recall",
  "situations.next_step.open_access_requests",
] as const

export type NextStepMessageCode = (typeof NextStepMessageCodes)[number]

const openTicket = {
  targetType: "helpdesk.ticket",
  readCapability: "helpdesk.ticket.read",
  messageCode: "situations.next_step.open_ticket",
} as const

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
  ticket_response_deadline: openTicket,
  ticket_resolution_deadline: openTicket,
  payee_account_unconfirmed: {
    targetType: "party.party",
    readCapability: "party.read",
    messageCode: "situations.next_step.open_payee_accounts",
  },
  delivery_difference: {
    targetType: "sales.delivery",
    readCapability: "sales.order.read",
    messageCode: "situations.next_step.open_delivery_difference",
  },
  return_waiting: {
    targetType: "sales.customer_return",
    readCapability: "sales.order.read",
    messageCode: "situations.next_step.open_customer_return",
  },
  payment_promise_broken: {
    targetType: "communication.reminder_hold",
    readCapability: "communication.reminder.read",
    messageCode: "situations.next_step.open_broken_promise",
  },
  delivery_late: {
    targetType: "sales.order",
    readCapability: "sales.order.read",
    messageCode: "situations.next_step.open_late_order",
  },
  arrival_late: {
    targetType: "procurement.purchase_order",
    readCapability: "procurement.purchase_order.read",
    messageCode: "situations.next_step.open_late_purchase",
  },
  lot_date_near: {
    targetType: "inventory.warehouse",
    readCapability: "inventory.stock.read",
    messageCode: "situations.next_step.open_lots_near_date",
  },
  allowance_used: {
    targetType: "helpdesk.service_agreement",
    readCapability: "helpdesk.ticket.read",
    messageCode: "situations.next_step.open_agreement_use",
  },
  recall_quiet: {
    targetType: "quality.recall",
    readCapability: "quality.recall.read",
    messageCode: "situations.next_step.open_recall",
  },
  duty_exception_ending: {
    targetType: "authorization.duty_exception",
    readCapability: "authorization.duty_rule.read",
    messageCode: "situations.next_step.open_duty_conflicts",
  },
  access_review_due: {
    targetType: "authorization.access_reviews",
    readCapability: "authorization.access_review.open",
    messageCode: "situations.next_step.open_access_reviews",
  },
  access_review_unanswered: {
    targetType: "authorization.access_review",
    readCapability: "authorization.access_review.decide",
    messageCode: "situations.next_step.open_access_reviews",
  },
  access_request_waiting: {
    targetType: "authorization.access_request",
    readCapability: "authorization.role.assign",
    messageCode: "situations.next_step.open_access_requests",
  },
  // Emergency access has no screen yet (ADR-0245).
  emergency_access_asked: null,
  emergency_access_ended: null,
  // The screen for the look back at it does not exist yet (ADR-0239).
  emergency_sign_in: null,
  // Nor does the one for the history (ADR-0242).
  sign_in_failures: null,
  // The operator acts outside tumaata (ADR-0243).
  upkeep_due: null,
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

/** Units that a customer missed need a decision at once, high after a week (ADR-0211). */
export const deliveryDifferenceSeverity = (days: number): Severity =>
  days >= 7 ? "high" : "medium"

/** Days before a customer return is late: a decision is one person's, and goods have to travel. */
const returnPatience = {
  decision: { medium: 2, high: 7 },
  goods: { medium: 14, high: 30 },
} as const

/** A return that is still within its days needs nobody (ADR-0211). */
export const returnSeverity = (
  waitsFor: keyof typeof returnPatience,
  days: number,
): Severity | undefined => {
  if (days >= returnPatience[waitsFor].high) return "high"

  return days >= returnPatience[waitsFor].medium ? "medium" : undefined
}

/** A broken promise to pay is medium in its first week, and then high (ADR-0212). */
export const brokenPromiseSeverity = (daysPast: number): Severity =>
  daysPast > 7 ? "high" : "medium"

/** An order past its day is medium in its first week, and then high (ADR-0221). */
export const lateOrderSeverity = (daysLate: number): Severity => (daysLate > 7 ? "high" : "medium")

/** Stock that is near its date is medium, and high once it may not leave any more (ADR-0227). */
export const lotDateSeverity = (daysLeft: number): Severity => (daysLeft < 0 ? "high" : "medium")

/** Four fifths of the time an agreement includes is a warning, and all of it is high (ADR-0233). */
export const allowanceSeverity = (usedMinutes: number, included: number): Severity | undefined => {
  if (usedMinutes >= included) return "high"

  return usedMinutes * 5 >= included * 4 ? "medium" : undefined
}

/** A recall that nobody worked on for a week is medium, and high after two (ADR-0233). */
export const quietRecallSeverity = (days: number): Severity | undefined => {
  if (days >= 14) return "high"

  return days >= 7 ? "medium" : undefined
}

/** Working days before an untaken situation goes to the flow owner: one when high, else two. */
export const firstEscalationDays = (severity: Severity) => (severity === "high" ? 1 : 2)

/** Working days from the flow owner being told to the supervisor being told. */
export const secondEscalationDays = 2

/** When a situation first escalates, counted from when it was detected. */
export const firstEscalationDue = (severity: Severity, detectedAt: Date, hours: ServiceHours) =>
  workingDaysAfter(hours, detectedAt, firstEscalationDays(severity))

/**
 * What escalating a situation that is due does: the next level and when the next step falls due
 * (null after the last), counted from the instant it was due so a late run does not drift.
 */
export const nextEscalation = (level: number, due: Date, hours: ServiceHours) =>
  level === 0
    ? {
        level: 1,
        due: workingDaysAfter(hours, due, secondEscalationDays),
      }
    : { level: 2, due: null }

export const BusinessFlows = [
  "order_to_cash",
  "procure_to_pay",
  "service",
  "access",
  "stock",
] as const

export type BusinessFlow = (typeof BusinessFlows)[number]

/**
 * The business flow each situation type belongs to, for people who follow a flow. An approval belongs to
 * the flow of its document, so its source names it (ADR-0218).
 */
const flows = {
  receivable_overdue: "order_to_cash",
  bill_mismatch: "procure_to_pay",
  approval_waiting: null,
  ticket_response_deadline: "service",
  ticket_resolution_deadline: "service",
  payee_account_unconfirmed: "procure_to_pay",
  delivery_difference: "order_to_cash",
  return_waiting: "order_to_cash",
  payment_promise_broken: "order_to_cash",
  delivery_late: "order_to_cash",
  arrival_late: "procure_to_pay",
  lot_date_near: "stock",
  allowance_used: "service",
  recall_quiet: "stock",
  duty_exception_ending: "access",
  access_review_due: "access",
  access_review_unanswered: "access",
  access_request_waiting: "access",
  emergency_access_asked: "access",
  emergency_access_ended: "access",
  emergency_sign_in: "access",
  sign_in_failures: "access",
  upkeep_due: "access",
} as const satisfies Record<SituationType, BusinessFlow | null>

/** The flow of an approval: what Sales asks for is Order-to-Cash; the rest is about goods and bills bought. */
export const approvalFlow = (subjectType: string): BusinessFlow =>
  subjectType.startsWith("sales.") ? "order_to_cash" : "procure_to_pay"

export const flowOf = (type: SituationType, named: BusinessFlow | undefined): BusinessFlow =>
  named ?? flows[type] ?? "procure_to_pay"
