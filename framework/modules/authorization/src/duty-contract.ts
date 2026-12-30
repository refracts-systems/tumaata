import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  type DatabaseFailure,
  InstantString,
  TrimmedText,
  Uuid,
} from "../../../foundation/mod.ts"
import { Principal } from "../../auth/mod.ts"
import { Capability } from "./contract.ts"
import type {
  AuthorizationDenied,
  DutyExceptionNotFound,
  DutyExceptionOwnerInvalid,
  DutyRuleExists,
  DutyRuleInvalid,
  DutyRuleNotFound,
  GrantEndsInPast,
  GrantLegalEntityNotFound,
  TenantMembershipNotActive,
  TenantMembershipNotFound,
} from "./errors.ts"
import { RuleChangeNote } from "./rule-history-contract.ts"

const ScopedInput = { principal: Principal, tenantId: Uuid }

/** Two capabilities that one person should not hold in the same legal entity (ADR-0191). */
export const DutyRule = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  first: Capability,
  second: Capability,
  /** What one person could do with both. */
  risk: Schema.String,
  createdBy: Schema.String,
  createdAt: InstantString,
})

export type DutyRule = Schema.Schema.Type<typeof DutyRule>

/** Lets one person hold both duties until a day, with someone who answers for it (ADR-0199). */
export const DutyException = Schema.Struct({
  id: Uuid,
  ruleId: Uuid,
  userAccountId: Uuid,
  /** The one legal entity it covers; null for the whole tenant. */
  legalEntityId: Schema.NullOr(Uuid),
  owner: Uuid,
  reason: Schema.String,
  /** The last day it holds (UTC). */
  validTo: CalendarDate,
  givenBy: Schema.String,
  givenAt: InstantString,
  /** False after the last day; an exception that somebody ended is not listed. */
  inForce: Schema.Boolean,
})

export type DutyException = Schema.Schema.Type<typeof DutyException>

/** A person who holds both capabilities of a rule now. */
export const DutyConflict = Schema.Struct({
  ruleId: Uuid,
  userAccountId: Schema.String,
  /** The legal entities where both apply; null when both are held for the whole tenant. */
  legalEntityIds: Schema.NullOr(Schema.Array(Schema.String)),
  /** Whether it stands somewhere without an exception in force. */
  open: Schema.Boolean,
  /** The exceptions given for it, also those past their last day, whose owner is asked again. */
  exceptions: Schema.Array(DutyException),
})

export type DutyConflict = Schema.Schema.Type<typeof DutyConflict>

export const CreateDutyRulePayload = Schema.Struct({
  first: Capability,
  second: Capability,
  risk: TrimmedText(500),
})

export const CreateDutyRuleInput = Schema.Struct({
  ...ScopedInput,
  ...CreateDutyRulePayload.fields,
})

export const DutyRuleInput = Schema.Struct({ ...ScopedInput, ruleId: Uuid })

export const RemoveDutyRulePayload = Schema.Struct(RuleChangeNote)

export const RemoveDutyRuleInput = Schema.Struct({ ...DutyRuleInput.fields, ...RuleChangeNote })

export const DutyScopeInput = Schema.Struct(ScopedInput)

export const GiveDutyExceptionPayload = Schema.Struct({
  ruleId: Uuid,
  userAccountId: Uuid,
  legalEntityId: Schema.optionalKey(Uuid),
  owner: Uuid,
  reason: TrimmedText(500),
  validTo: CalendarDate,
})

export const GiveDutyExceptionInput = Schema.Struct({
  ...ScopedInput,
  ...GiveDutyExceptionPayload.fields,
})

export const DutyExceptionInput = Schema.Struct({ ...ScopedInput, exceptionId: Uuid })

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

export interface DutyRuleService {
  readonly list: (
    input: Schema.Codec.Encoded<typeof DutyScopeInput>,
  ) => Effect.Effect<ReadonlyArray<DutyRule>, CommonFailure>
  readonly create: (
    input: Schema.Codec.Encoded<typeof CreateDutyRuleInput>,
  ) => Effect.Effect<DutyRule, DutyRuleExists | DutyRuleInvalid | CommonFailure>
  readonly remove: (
    input: Schema.Codec.Encoded<typeof RemoveDutyRuleInput>,
  ) => Effect.Effect<void, DutyRuleNotFound | CommonFailure>
  /**
   * Allows a pair for one person until a day, before or after they hold it. The person does not give
   * or own it, unless they are the only active member.
   */
  readonly giveException: (
    input: Schema.Codec.Encoded<typeof GiveDutyExceptionInput>,
  ) => Effect.Effect<
    DutyException,
    | DutyExceptionOwnerInvalid
    | DutyRuleNotFound
    | GrantEndsInPast
    | GrantLegalEntityNotFound
    | TenantMembershipNotActive
    | TenantMembershipNotFound
    | CommonFailure
  >
  /** Ends an exception now. The conflict is open again and the grants stay. */
  readonly endException: (
    input: Schema.Codec.Encoded<typeof DutyExceptionInput>,
  ) => Effect.Effect<void, DutyExceptionNotFound | CommonFailure>
  /** Who breaks a rule now, read from the grants in force, with the exceptions given for it. */
  readonly conflicts: (
    input: Schema.Codec.Encoded<typeof DutyScopeInput>,
  ) => Effect.Effect<ReadonlyArray<DutyConflict>, CommonFailure>
}

export const DutyRuleService = Context.Service<DutyRuleService>("tumaata/DutyRuleService")
