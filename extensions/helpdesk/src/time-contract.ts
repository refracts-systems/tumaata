import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  type DatabaseFailure,
  InstantString,
  TrimmedText,
  Uuid,
} from "../../../framework/foundation/mod.ts"
import { Principal } from "../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../framework/modules/authorization/mod.ts"
import { ServiceAllowance } from "./agreement-contract.ts"
import type {
  ServiceAgreementNotFound,
  ServiceAgreementPeriodInvalid,
  TicketNotFound,
  TimeEntryNotFound,
  TimeEntryRefused,
} from "./errors.ts"

const Scope = { principal: Principal, tenantId: Uuid }

const worked = {
  workedOn: CalendarDate,
  minutes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 })),
  /** What was done, which the customer may be shown. */
  note: TrimmedText(500),
}

export const RecordTimePayload = Schema.Struct({
  /** Repeating the request with the same id records it once. */
  entryId: Uuid,
  ...worked,
  /** Why the customer does not use up time for this, such as a mistake of ours; left out when they do. */
  freeBecause: Schema.optionalKey(TrimmedText(500)),
})

export const RecordTimeInput = Schema.Struct({
  ...Scope,
  ticketId: Uuid,
  ...RecordTimePayload.fields,
})

export const WithdrawTimeInput = Schema.Struct({
  ...Scope,
  entryId: Uuid,
  reason: TrimmedText(500),
})

export const ListTimeInput = Schema.Struct({ ...Scope, ticketId: Uuid })

/** Time one person worked on a ticket. It is withdrawn when it was wrong, and never edited. */
export const TimeEntry = Schema.Struct({
  id: Uuid,
  ticketId: Uuid,
  worker: Schema.String,
  ...worked,
  freeBecause: Schema.NullOr(Schema.String),
  recordedAt: InstantString,
  withdrawnBy: Schema.NullOr(Schema.String),
  withdrawnAt: Schema.NullOr(InstantString),
  withdrawnBecause: Schema.NullOr(Schema.String),
})

export type TimeEntry = Schema.Schema.Type<typeof TimeEntry>

export const AgreementUseInput = Schema.Struct({
  ...Scope,
  agreementId: Uuid,
  /** The period that this day is in; a day of the agreement. */
  on: CalendarDate,
})

/** What a customer used of an agreement in one period. */
export const AgreementUse = Schema.Struct({
  agreementId: Uuid,
  allowance: Schema.NullOr(ServiceAllowance),
  /** The month, or the whole agreement when the allowance is for all of it. */
  from: CalendarDate,
  to: Schema.NullOr(CalendarDate),
  usedMinutes: Schema.Int,
  freeMinutes: Schema.Int,
  /** Below zero when more was worked than is included; null without an allowance. */
  remainingMinutes: Schema.NullOr(Schema.Int),
  /** The tickets behind it, the most time first. */
  tickets: Schema.Array(
    Schema.Struct({
      ticketId: Uuid,
      number: Schema.String,
      title: Schema.String,
      usedMinutes: Schema.Int,
      freeMinutes: Schema.Int,
    }),
  ),
})

export type AgreementUse = Schema.Schema.Type<typeof AgreementUse>

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

/** The part of the Helpdesk that keeps the time worked on tickets (ADR-0232). */
export interface TicketTime {
  /** Records the caller's own time; needs `helpdesk.ticket.resolve`. */
  readonly recordTime: (
    input: Schema.Codec.Encoded<typeof RecordTimeInput>,
  ) => Effect.Effect<TimeEntry, TicketNotFound | TimeEntryRefused | CommonFailure>
  /** By the person who worked, or whoever may assign the ticket. Doing it again changes nothing. */
  readonly withdrawTime: (
    input: Schema.Codec.Encoded<typeof WithdrawTimeInput>,
  ) => Effect.Effect<TimeEntry, TimeEntryNotFound | CommonFailure>
  /** For whoever reads every ticket and the assignee; a requester does not see it. */
  readonly listTime: (
    input: Schema.Codec.Encoded<typeof ListTimeInput>,
  ) => Effect.Effect<ReadonlyArray<TimeEntry>, TicketNotFound | CommonFailure>
  readonly agreementUse: (
    input: Schema.Codec.Encoded<typeof AgreementUseInput>,
  ) => Effect.Effect<
    AgreementUse,
    ServiceAgreementNotFound | ServiceAgreementPeriodInvalid | CommonFailure
  >
}
