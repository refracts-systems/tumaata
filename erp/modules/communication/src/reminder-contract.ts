import * as Schema from "effect/Schema"

import { CalendarDate, InstantString, Uuid } from "../../../../framework/foundation/mod.ts"
import { RuleChangeNote } from "../../../../framework/modules/authorization/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import { OverdueDocument } from "../../settlement/mod.ts"

const Scope = { principal: Principal, tenantId: Uuid }
const EntityScope = { ...Scope, legalEntityId: Uuid }
const Reason = Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(500))
const Days = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 }))
const Money = OverdueDocument.fields.openAmount

/**
 * When a legal entity reminds its customers. The first day of each level counts from the due date;
 * a customer hears from it once per interval at most.
 */
export const ReminderPolicy = Schema.Struct({
  legalEntityId: Uuid,
  levelFromDays: Schema.Array(Days).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(3),
    Schema.makeFilter((days) => days.every((day, index) => index === 0 || day > days[index - 1]!)),
  ),
  intervalDays: Days,
})

export type ReminderPolicy = Schema.Schema.Type<typeof ReminderPolicy>

/** Why somebody does not want a customer, or one invoice, reminded for now. */
export const ReminderHoldKind = Schema.Literals(["disputed", "promised", "postponed"])

export const ReminderHold = Schema.Struct({
  holdId: Uuid,
  legalEntityId: Uuid,
  partyId: Uuid,
  /** Null when it holds everything of the customer. */
  invoiceId: Schema.NullOr(Uuid),
  kind: ReminderHoldKind,
  /** The day reminders start again; null until somebody releases it. */
  until: Schema.NullOr(CalendarDate),
  reason: Schema.String,
  setBy: Schema.String,
  setAt: InstantString,
})

export type ReminderHold = Schema.Schema.Type<typeof ReminderHold>

/** Why an overdue invoice is not in a message. */
export const ReminderItemLeftOut = Schema.Literals(["held", "too-early", "no-longer-overdue"])

export type ReminderItemLeftOut = Schema.Schema.Type<typeof ReminderItemLeftOut>

/** Why a customer gets no message. */
export const ReminderLeftOut = Schema.Literals([
  "nothing-left",
  "covered-by-credit",
  "in-progress",
  "recently-reminded",
  "no-address",
  "address-changed",
  "withdrawn",
])

export type ReminderLeftOut = Schema.Schema.Type<typeof ReminderLeftOut>

export const ReminderProposalItem = Schema.Struct({
  invoiceId: Uuid,
  number: Schema.String,
  openAmount: Money,
  dueDate: CalendarDate,
  daysOverdue: Schema.Int,
  level: Schema.Int,
  leftOut: Schema.NullOr(ReminderItemLeftOut),
})

export type ReminderProposalItem = Schema.Schema.Type<typeof ReminderProposalItem>

export const ReminderProposalCustomer = Schema.Struct({
  partyId: Uuid,
  level: Schema.Int,
  /** What the message would ask for. */
  amount: Money,
  /** Credit notes and payments that nobody applied yet; zero or negative. */
  unappliedCredit: Money,
  items: Schema.Array(ReminderProposalItem),
  leftOut: Schema.NullOr(ReminderLeftOut),
  contacts: Schema.Array(
    Schema.Struct({ contactId: Uuid, name: Schema.String, address: Schema.String }),
  ),
  /** The contact written to last, or the only one; null when a person has to choose. */
  suggestedContactId: Schema.NullOr(Uuid),
})

export const ReminderProposal = Schema.Struct({
  legalEntityId: Uuid,
  asOf: CalendarDate,
  policy: ReminderPolicy,
  customers: Schema.Array(ReminderProposalCustomer),
})

export const ReminderStatus = Schema.Literals([
  "queued",
  "sending",
  "accepted",
  "skipped",
  "failed",
  "reconciling",
])

export const ReminderMessage = Schema.Struct({
  messageId: Uuid,
  partyId: Uuid,
  contactId: Uuid,
  to: Schema.String,
  level: Schema.NullOr(Schema.Int),
  /** Skipped was never sent, reconciling may have arrived and is never sent again by itself. */
  status: ReminderStatus,
  reason: Schema.NullOr(Schema.String),
  attemptCount: Schema.Int,
  lastAttemptAt: Schema.NullOr(InstantString),
  items: Schema.Array(
    Schema.Struct({
      invoiceId: Uuid,
      number: Schema.NullOr(Schema.String),
      dueDate: Schema.NullOr(CalendarDate),
      /** What the message asked for; null while it is not sent, or when it was left out. */
      amount: Schema.NullOr(Money),
      leftOut: Schema.NullOr(ReminderItemLeftOut),
    }),
  ),
})

const RunFields = {
  runId: Uuid,
  legalEntityId: Uuid,
  asOf: CalendarDate,
  startedBy: Schema.String,
  startedAt: InstantString,
}

export const ReminderRun = Schema.Struct({
  ...RunFields,
  messages: Schema.Array(ReminderMessage),
})

export type ReminderRun = Schema.Schema.Type<typeof ReminderRun>

export const ReminderRunSummary = Schema.Struct({
  ...RunFields,
  counts: Schema.Array(Schema.Struct({ status: ReminderStatus, messages: Schema.Int })),
})

export const ProposeRemindersInput = Schema.Struct(EntityScope)
export const GetReminderPolicyInput = Schema.Struct(EntityScope)
export const ListReminderHoldsInput = Schema.Struct(EntityScope)

export const SetReminderPolicyPayload = Schema.Struct({
  ...ReminderPolicy.fields,
  ...RuleChangeNote,
})

export const SetReminderPolicyInput = Schema.Struct({
  ...Scope,
  ...SetReminderPolicyPayload.fields,
})

export const HoldRemindersInput = Schema.Struct({
  ...EntityScope,
  partyId: Uuid,
  invoiceId: Schema.NullOr(Uuid),
  kind: ReminderHoldKind,
  until: Schema.NullOr(CalendarDate),
  reason: Reason,
}).check(Schema.makeFilter(({ kind, until }) => kind !== "promised" || until !== null))

export const ReleaseReminderHoldInput = Schema.Struct({ ...Scope, holdId: Uuid })

/** What a person reviewed and kept: which invoices of a customer, and who is written to. */
const ReviewedReminder = Schema.Struct({
  partyId: Uuid,
  contactId: Uuid,
  address: Schema.String,
  invoiceIds: Schema.Array(Uuid).check(Schema.isMinLength(1), Schema.isMaxLength(200)),
})

export const StartReminderRunInput = Schema.Struct({
  ...EntityScope,
  /** Chosen by the client, so a retried request starts one run. */
  runId: Uuid,
  messages: Schema.Array(ReviewedReminder).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(500),
    Schema.makeFilter((rows) => new Set(rows.map(({ partyId }) => partyId)).size === rows.length),
  ),
})

export const ReminderRunInput = Schema.Struct({ ...Scope, runId: Uuid })

export const ListReminderRunsInput = Schema.Struct({
  ...EntityScope,
  /** The run id where the previous page ended. */
  cursor: Schema.optionalKey(Uuid),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
})
