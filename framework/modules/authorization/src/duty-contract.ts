import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { type DatabaseFailure, InstantString, TrimmedText, Uuid } from "../../../foundation/mod.ts"
import { Principal } from "../../auth/mod.ts"
import { Capability } from "./contract.ts"
import type {
  AuthorizationDenied,
  DutyRuleExists,
  DutyRuleInvalid,
  DutyRuleNotFound,
} from "./errors.ts"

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

/** A person who holds both capabilities of a rule now. */
export const DutyConflict = Schema.Struct({
  ruleId: Uuid,
  userAccountId: Schema.String,
  /** The legal entities where both apply; null when both are held for the whole tenant. */
  legalEntityIds: Schema.NullOr(Schema.Array(Schema.String)),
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

export const DutyScopeInput = Schema.Struct(ScopedInput)

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

export interface DutyRuleService {
  readonly list: (
    input: Schema.Codec.Encoded<typeof DutyScopeInput>,
  ) => Effect.Effect<ReadonlyArray<DutyRule>, CommonFailure>
  readonly create: (
    input: Schema.Codec.Encoded<typeof CreateDutyRuleInput>,
  ) => Effect.Effect<DutyRule, DutyRuleExists | DutyRuleInvalid | CommonFailure>
  readonly remove: (
    input: Schema.Codec.Encoded<typeof DutyRuleInput>,
  ) => Effect.Effect<void, DutyRuleNotFound | CommonFailure>
  /** Who breaks a rule now, read from the grants in force. It reports; it blocks nothing. */
  readonly conflicts: (
    input: Schema.Codec.Encoded<typeof DutyScopeInput>,
  ) => Effect.Effect<ReadonlyArray<DutyConflict>, CommonFailure>
}

export const DutyRuleService = Context.Service<DutyRuleService>("tumaata/DutyRuleService")
