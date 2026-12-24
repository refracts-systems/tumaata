import {
  daysBetween,
  formatSignedMinor,
  requireSignedMajorToMinor,
} from "../../../../framework/foundation/mod.ts"
import type { OverdueDocument } from "../../settlement/mod.ts"
import type { ReminderLeftOut, ReminderPolicy, ReminderProposalItem } from "./reminder-contract.ts"

type Policy = Pick<ReminderPolicy, "levelFromDays" | "intervalDays">

/** Used until a legal entity sets its own. */
export const defaultReminderPolicy: Policy = { levelFromDays: [1, 15, 30], intervalDays: 7 }

/** What is known about one customer at the moment somebody asks. */
interface ReminderFacts {
  readonly overdue: ReadonlyArray<OverdueDocument>
  /** An invoice id, or null for a hold on the whole customer. */
  readonly held: ReadonlySet<string | null>
  /** The level that each invoice was last reminded at. */
  readonly remindedAt: ReadonlyMap<string, number>
  readonly unappliedCredit: string
  readonly inProgress: boolean
  /** The day of the last message that was sent or may have been. */
  readonly lastReminded: string | null
  readonly today: string
}

const minor = (value: string) => requireSignedMajorToMinor(value, 2)

/** An invoice rises one level per reminder, so nobody gets the last warning first. */
const assessItem = (
  document: OverdueDocument,
  { held, remindedAt }: ReminderFacts,
  { levelFromDays }: Policy,
): ReminderProposalItem => {
  const reached = levelFromDays.filter((days) => document.daysOverdue >= days).length
  const isHeld = held.has(null) || held.has(document.invoiceId)
  const { invoiceId, number, openAmount, dueDate, daysOverdue } = document

  return {
    invoiceId,
    number,
    openAmount,
    dueDate,
    daysOverdue,
    level: Math.min(reached, (remindedAt.get(invoiceId) ?? 0) + 1),
    leftOut: isHeld ? "held" : reached === 0 ? "too-early" : null,
  }
}

/**
 * What a customer would be reminded of now, and why not. The proposal and the check right before
 * sending both ask this, so they cannot disagree about the rules (ADR-0201).
 */
export const assessCustomer = (facts: ReminderFacts, policy: Policy) => {
  const items = facts.overdue.map((document) => assessItem(document, facts, policy))
  const due = items.filter((item) => item.leftOut === null)
  const amount = due.reduce((sum, item) => sum + minor(item.openAmount), 0n)

  const wasRecent =
    facts.lastReminded !== null &&
    daysBetween(facts.lastReminded, facts.today) < policy.intervalDays

  const leftOut = ((): ReminderLeftOut | null => {
    if (due.length === 0) return "nothing-left"

    if (amount + minor(facts.unappliedCredit) <= 0n) return "covered-by-credit"

    if (facts.inProgress) return "in-progress"

    return wasRecent ? "recently-reminded" : null
  })()

  return {
    items,
    leftOut,
    amount: formatSignedMinor(amount, 2),
    unappliedCredit: facts.unappliedCredit,
    level: Math.max(0, ...due.map((item) => item.level)),
  }
}

export type AssessedCustomer = ReturnType<typeof assessCustomer>
