import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { PublishedHours } from "../../../erp/modules/situations/mod.ts"
import {
  CalendarDate,
  type DatabaseFailure,
  InstantString,
  TrimmedText,
  Uuid,
} from "../../../framework/foundation/mod.ts"
import { Principal } from "../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../framework/modules/authorization/mod.ts"
import { ClockMetric, ServiceTargets, TicketPriority } from "./contract.ts"
import type {
  ServiceAgreementNotFound,
  ServiceAgreementOverlaps,
  ServiceAgreementPeriodInvalid,
  TicketCustomerRefused,
} from "./errors.ts"

const Scope = { principal: Principal, tenantId: Uuid }

/** Working time that the price of an agreement includes (ADR-0232). */
export const ServiceAllowance = Schema.Struct({
  minutes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000_000 })),
  /** Each month anew, without what an earlier month left, or once for the whole agreement. */
  per: Schema.Literals(["month", "agreement"]),
})

export type ServiceAllowance = Schema.Schema.Type<typeof ServiceAllowance>

const terms = {
  legalEntityId: Uuid,
  customerId: Uuid,
  /** The number or name of the signed contract. */
  reference: TrimmedText(120),
  startsOn: CalendarDate,
  /** The last day it counts; null for one without an end. */
  endsOn: Schema.NullOr(CalendarDate),
  /** Hours of its own, such as day and night; null for those of the legal entity. */
  hours: Schema.NullOr(PublishedHours),
  targets: ServiceTargets.check(Schema.isMinLength(1)),
  /** Null or left out when the agreement says nothing about working time. */
  allowance: Schema.NullOr(ServiceAllowance).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
}

/** What a legal entity promised one customer for a period (ADR-0198 decision 5). */
export const ServiceAgreement = Schema.Struct({
  id: Uuid,
  ...terms,
  signedBy: Schema.String,
  signedAt: InstantString,
  /** Who shortened it, and why; null while it runs as it was signed. */
  endedBy: Schema.NullOr(Schema.String),
  endReason: Schema.NullOr(Schema.String),
})

export type ServiceAgreement = Schema.Schema.Type<typeof ServiceAgreement>

/** What a person sends to sign an agreement. */
export const SignAgreementPayload = Schema.Struct(terms).check(
  Schema.makeFilter(({ startsOn, endsOn }) => endsOn === null || endsOn >= startsOn, {
    expected: "a last day that is not before the first",
  }),
)

export const SignAgreementInput = Schema.Struct({ ...Scope, ...terms }).check(
  Schema.makeFilter(({ startsOn, endsOn }) => endsOn === null || endsOn >= startsOn, {
    expected: "a last day that is not before the first",
  }),
)

/** Ends an agreement earlier than it was signed for. */
export const EndAgreementInput = Schema.Struct({
  ...Scope,
  agreementId: Uuid,
  endsOn: CalendarDate,
  reason: TrimmedText(500),
})

export const ListAgreementsInput = Schema.Struct({
  ...Scope,
  legalEntityId: Uuid,
  customerId: Schema.optionalKey(Uuid),
})

export const ServiceReportInput = Schema.Struct({
  ...Scope,
  legalEntityId: Uuid,
  /** Only the tickets of this customer. */
  customerId: Schema.optionalKey(Uuid),
  /** Days in the time zone of the legal entity's service hours, both included. */
  from: CalendarDate,
  to: CalendarDate,
})

/** How the promises that ended in a period were kept. */
export const ServiceReportLine = Schema.Struct({
  metric: ClockMetric,
  priority: TicketPriority,
  /** Clocks that ended with a promise. */
  promised: Schema.Int,
  kept: Schema.Int,
  breached: Schema.Int,
  /** Clocks that ended without a promise. */
  unpromised: Schema.Int,
})

export type ServiceReportLine = Schema.Schema.Type<typeof ServiceReportLine>

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

/** The part of the Helpdesk that keeps what was promised to a customer. */
export interface ServiceAgreements {
  /** Terms are never edited: end the agreement and sign the next one. */
  readonly signAgreement: (
    input: Schema.Codec.Encoded<typeof SignAgreementInput>,
  ) => Effect.Effect<
    ServiceAgreement,
    ServiceAgreementOverlaps | TicketCustomerRefused | CommonFailure
  >
  /** Makes the last day earlier, once. A clock that runs keeps what it was promised. */
  readonly endAgreement: (
    input: Schema.Codec.Encoded<typeof EndAgreementInput>,
  ) => Effect.Effect<
    ServiceAgreement,
    ServiceAgreementNotFound | ServiceAgreementPeriodInvalid | CommonFailure
  >
  /** The latest first; needs `helpdesk.ticket.read`. */
  readonly listAgreements: (
    input: Schema.Codec.Encoded<typeof ListAgreementsInput>,
  ) => Effect.Effect<ReadonlyArray<ServiceAgreement>, CommonFailure>
  readonly serviceReport: (
    input: Schema.Codec.Encoded<typeof ServiceReportInput>,
  ) => Effect.Effect<ReadonlyArray<ServiceReportLine>, CommonFailure>
}
