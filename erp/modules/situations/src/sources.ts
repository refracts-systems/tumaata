import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as Schema from "effect/Schema"

import type { DatabaseFailure } from "../../../../framework/foundation/mod.ts"
import type { Principal } from "../../../../framework/modules/auth/mod.ts"
import type {
  AuthorizationDenied,
  CapabilityType,
} from "../../../../framework/modules/authorization/mod.ts"
import {
  type BusinessFlow,
  type LegalEntitySituationType,
  type Severity,
  type TenantSituationType,
  TenantSituationTypes,
} from "./rules.ts"

/** Where a detector looks: one legal entity, or null for what belongs to the whole tenant. */
export type SituationScope<Entity extends string | null> = {
  readonly principal: Schema.Schema.Type<typeof Principal>
  readonly tenantId: string
  readonly legalEntityId: Entity
}

/** A subject that needs a situation now, and how severe it is. */
export type Finding = {
  readonly subjectType: string
  readonly severity: Severity
  /** The flow it belongs to, where the type alone does not say. */
  readonly flow?: BusinessFlow
  /** Who else is told when it opens or gets worse: the holders of this capability. */
  readonly notify?: CapabilityType
  /** And these people. */
  readonly tell?: ReadonlyArray<string>
}

/** Every subject of one type that needs a situation, by its id; one that is absent is resolved. */
export type Found = ReadonlyMap<string, Finding>

type ReadFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

type Read<Entity extends string | null> = (
  scope: SituationScope<Entity>,
  at: Date,
) => Effect.Effect<Found, ReadFailure>

/**
 * Reads one situation type from the module that owns its facts (ADR-0202), with the caller's own rights;
 * a refusal leaves the situations of the type as they are.
 */
export type SituationSource =
  | { readonly type: LegalEntitySituationType; readonly read: Read<string> }
  | { readonly type: TenantSituationType; readonly read: Read<null> }

/** What modules above Situations detect; each adds its own with `contributeSituations`. */
export const SituationSources = Context.Service<ReadonlyArray<SituationSource>>(
  "tumaata/SituationSources",
)

export const isTenantSource = (
  source: SituationSource,
): source is Extract<SituationSource, { readonly type: TenantSituationType }> =>
  TenantSituationTypes.some((type) => type === source.type)

/** Adds the situations of one owner to those that the Layers under it contribute. */
export const contributeSituations = <E, R>(
  sources: Effect.Effect<ReadonlyArray<SituationSource>, E, R>,
) =>
  Layer.effect(
    SituationSources,
    Effect.gen(function* () {
      const others = yield* SituationSources

      return [...others, ...(yield* sources)]
    }),
  )

/** The bottom of the pile: nobody contributes. */
export const NoSituationSourcesLive = Layer.succeed(SituationSources, [])
