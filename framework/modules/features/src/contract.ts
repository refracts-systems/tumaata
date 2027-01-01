import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { LocalizedText } from "../../../foundation/document-template/mod.ts"
import { CalendarDate, type DatabaseFailure, DottedName, Uuid } from "../../../foundation/mod.ts"
import { Principal, type TenantTimeZoneUnknown } from "../../auth/mod.ts"
import { type AuthorizationDenied, RuleChangeNote } from "../../authorization/mod.ts"

export const FeatureCapabilities = {
  read: "features.feature.read",
  configure: "features.feature.configure",
} as const

export const FeatureState = Schema.Struct({
  id: DottedName,
  title: LocalizedText,
  /** What is different at work once it is on. */
  change: LocalizedText,
  on: Schema.Boolean,
  /**
   * Why it is on or off: the company chose so, its day for all has come, the company started after it was
   * delivered, or nobody has chosen yet.
   */
  because: Schema.Literals(["chosen", "on_for_all", "new_company", "not_chosen"]),
  deliveredOn: CalendarDate,
  /** From this day it is on for everybody and cannot be turned off. */
  onForAllFrom: CalendarDate,
})

export type FeatureState = typeof FeatureState.Type

export const FeaturesInput = Schema.Struct({ principal: Principal, tenantId: Uuid })

export const ChooseFeaturePayload = Schema.Struct({ on: Schema.Boolean, ...RuleChangeNote })

export const ChooseFeatureInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  feature: DottedName,
  ...ChooseFeaturePayload.fields,
})

export class FeatureNotFound extends Schema.TaggedError<FeatureNotFound>()("FeatureNotFound", {
  feature: Schema.String,
}) {}

/** Its day has come: it is on for everybody. */
export class FeatureOnForAll extends Schema.TaggedError<FeatureOnForAll>()("FeatureOnForAll", {
  feature: Schema.String,
  since: CalendarDate,
}) {}

/** The changes that a company turns on when it is ready (ADR-0308). */
export interface FeatureService {
  readonly list: (
    input: Schema.Codec.Encoded<typeof FeaturesInput>,
  ) => Effect.Effect<
    ReadonlyArray<FeatureState>,
    AuthorizationDenied | DatabaseFailure | Schema.SchemaError | TenantTimeZoneUnknown
  >
  /** Turns a feature on or off before its day, with why. */
  readonly choose: (
    input: Schema.Codec.Encoded<typeof ChooseFeatureInput>,
  ) => Effect.Effect<
    FeatureState,
    | AuthorizationDenied
    | DatabaseFailure
    | FeatureNotFound
    | FeatureOnForAll
    | Schema.SchemaError
    | TenantTimeZoneUnknown
  >
  /**
   * For the module that owns the feature, inside its own authorized command. A choice made meanwhile counts
   * from the next command on.
   */
  readonly isOn: (
    tenantId: string,
    feature: string,
  ) => Effect.Effect<boolean, DatabaseFailure | FeatureNotFound | TenantTimeZoneUnknown>
}

export const FeatureService = Context.Service<FeatureService>("tumaata/FeatureService")
