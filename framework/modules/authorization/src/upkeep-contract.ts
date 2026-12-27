import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { type DatabaseFailure, InstantString, Uuid } from "../../../foundation/mod.ts"
import { Principal } from "../../auth/mod.ts"
import type { AuthorizationDenied } from "./errors.ts"

export const UpkeepScopeInput = Schema.Struct({ principal: Principal, tenantId: Uuid })

/** `soon` leaves time to plan; `now` is a known flaw or a secret past its day. */
export const UpkeepState = Schema.Literals(["fine", "soon", "now"])

export type UpkeepState = Schema.Schema.Type<typeof UpkeepState>

/** A check that did not run for so many days says nothing any more. */
export const upkeepStaleDays = 3

export const UpkeepCheck = Schema.Struct({
  id: Schema.String,
  /** `identity_provider`, or `secret:` with the name in `docs/operations/secrets.md`. */
  subject: Schema.String,
  state: UpkeepState,
  /** The version that runs, or the day on which the secret was made; null when nobody recorded it. */
  current: Schema.NullOr(Schema.String),
  /** The version that ends the flaw, or the day by which to replace the secret. */
  wanted: Schema.NullOr(Schema.String),
  /** The provider's own notice of the flaw. */
  reference: Schema.NullOr(Schema.String),
  checkedAt: InstantString,
  /** The last answer is old, so somebody has to look at the process that checks. */
  stale: Schema.Boolean,
})

export type UpkeepCheck = Schema.Schema.Type<typeof UpkeepCheck>

export const Upkeep = Schema.Struct({
  /** The deployment has other tenants, so its upkeep is the operator's alone and nothing is shown. */
  sharedWithOtherTenants: Schema.Boolean,
  checks: Schema.Array(UpkeepCheck),
})

export type Upkeep = Schema.Schema.Type<typeof Upkeep>

/** Whether the sign-in system and the secrets of the deployment need somebody (ADR-0243). */
export interface UpkeepService {
  readonly read: (
    input: Schema.Codec.Encoded<typeof UpkeepScopeInput>,
    at?: Date,
  ) => Effect.Effect<Upkeep, AuthorizationDenied | DatabaseFailure | Schema.SchemaError>
}

export const UpkeepService = Context.Service<UpkeepService>("tumaata/UpkeepService")

export type UpkeepFinding = Omit<UpkeepCheck, "id" | "checkedAt" | "stale">

/** Writes what was found. It belongs to the process that checks, and no request reaches it. */
export interface UpkeepRecorder {
  /** Replaces the findings whose subject starts with a prefix. */
  readonly replace: (
    prefix: string,
    findings: ReadonlyArray<UpkeepFinding>,
  ) => Effect.Effect<void, DatabaseFailure>
  /** Records a finding only while its subject has none, for a check that never got an answer. */
  readonly recordFirst: (finding: UpkeepFinding) => Effect.Effect<void, DatabaseFailure>
}

export const UpkeepRecorder = Context.Service<UpkeepRecorder>("tumaata/UpkeepRecorder")
