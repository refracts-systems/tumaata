import * as Schema from "effect/Schema"

import { InstantString, Uuid } from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"

/**
 * The kinds of e-mail tumaata writes to its own users. A message to a customer or supplier is not one:
 * whoever sends it decides.
 */
export const EmailKinds = ["situation_escalation"] as const

export const EmailKind = Schema.Literals(EmailKinds)

export type EmailKind = Schema.Schema.Type<typeof EmailKind>

export const EmailSeverity = Schema.Literals(["low", "medium", "high"])

export type EmailSeverity = Schema.Schema.Type<typeof EmailSeverity>

/**
 * What one user gets of a kind. When `wanted` is false, messages from `requiredFrom` on still come,
 * because the tenant requires them; null means it requires none.
 */
export const EmailPreference = Schema.Struct({
  kind: EmailKind,
  wanted: Schema.Boolean,
  requiredFrom: Schema.NullOr(EmailSeverity),
})

export type EmailPreference = Schema.Schema.Type<typeof EmailPreference>

export const EmailRequirement = Schema.Struct({
  kind: EmailKind,
  /** Null when every user decides alone. */
  requiredFrom: Schema.NullOr(EmailSeverity),
  setBy: Schema.String,
  setAt: InstantString,
})

export type EmailRequirement = Schema.Schema.Type<typeof EmailRequirement>

const Scope = { principal: Principal, tenantId: Uuid }

export const ListMyEmailPreferencesInput = Schema.Struct(Scope)

export const SetMyEmailPreferenceInput = Schema.Struct({
  ...Scope,
  kind: EmailKind,
  wanted: Schema.Boolean,
})

export const SetEmailRequirementInput = Schema.Struct({
  ...Scope,
  kind: EmailKind,
  requiredFrom: Schema.NullOr(EmailSeverity),
})
