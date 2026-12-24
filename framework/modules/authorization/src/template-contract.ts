import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { type DatabaseFailure, Uuid } from "../../../foundation/mod.ts"
import { Principal } from "../../auth/mod.ts"
import { Capability } from "./contract.ts"
import type {
  AuthorizationDenied,
  RoleTemplateAdditionInvalid,
  RoleTemplateNotFound,
} from "./errors.ts"
import { CreateRolePayload, GrantScope, type Role, type RoleService } from "./role-contract.ts"

const ScopedInput = { principal: Principal, tenantId: Uuid }

/** A role that tumaata proposes; the client names it from the key (ADR-0144). */
export const RoleTemplateView = Schema.Struct({
  key: Schema.String,
  version: Schema.Int,
  /** The narrowest place that a grant of it can be limited to. */
  scope: GrantScope,
  capabilities: Schema.Array(Capability),
})

/** Two capabilities tumaata suggests to keep apart, and whether the tenant has a rule for them. */
export const SuggestedDutyRule = Schema.Struct({
  key: Schema.String,
  first: Capability,
  second: Capability,
  inUse: Schema.Boolean,
})

export const RoleTemplateCatalog = Schema.Struct({
  templates: Schema.Array(RoleTemplateView),
  dutyRules: Schema.Array(SuggestedDutyRule),
})

export type RoleTemplateCatalog = Schema.Schema.Type<typeof RoleTemplateCatalog>

/** How a copied role differs from the template today. */
export const RoleTemplateDifference = Schema.Struct({
  roleId: Uuid,
  template: Schema.String,
  /** The version the copy was last compared with, and the one that tumaata ships now. */
  fromVersion: Schema.Int,
  toVersion: Schema.Int,
  /** New since `fromVersion`; nobody gets one until an administrator accepts it. */
  added: Schema.Array(Capability),
  /** In the template before, and left out of the copy. */
  without: Schema.Array(Capability),
  /** Only in the copy. */
  extra: Schema.Array(Capability),
})

export type RoleTemplateDifference = Schema.Schema.Type<typeof RoleTemplateDifference>

export const CopyRoleTemplatePayload = Schema.Struct({
  name: CreateRolePayload.fields.name,
  description: CreateRolePayload.fields.description,
})

/** The additions to take; the others are declined and are not asked about again. */
export const AcceptRoleTemplatePayload = Schema.Struct({ accept: Schema.Array(Capability) })

export const TemplateScopeInput = Schema.Struct(ScopedInput)

export const CopyRoleTemplateInput = Schema.Struct({
  ...ScopedInput,
  template: Schema.String,
  ...CopyRoleTemplatePayload.fields,
})

export const TemplatedRoleInput = Schema.Struct({ ...ScopedInput, roleId: Uuid })

export const AcceptRoleTemplateInput = Schema.Struct({
  ...TemplatedRoleInput.fields,
  ...AcceptRoleTemplatePayload.fields,
})

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

/** Copies the roles tumaata proposes, and shows a copy what a newer version adds (ADR-0199). */
export interface RoleTemplateService {
  readonly catalog: (
    input: Schema.Codec.Encoded<typeof TemplateScopeInput>,
  ) => Effect.Effect<RoleTemplateCatalog, CommonFailure>
  readonly copy: (
    input: Schema.Codec.Encoded<typeof CopyRoleTemplateInput>,
  ) => Effect.Effect<
    Role,
    RoleTemplateNotFound | Effect.Error<ReturnType<RoleService["create"]>> | CommonFailure
  >
  /** Fails as not found for a role that was not copied from a template. */
  readonly difference: (
    input: Schema.Codec.Encoded<typeof TemplatedRoleInput>,
  ) => Effect.Effect<RoleTemplateDifference, RoleTemplateNotFound | CommonFailure>
  /** Changes the role like `RoleService.update`, with the same refusals. */
  readonly accept: (
    input: Schema.Codec.Encoded<typeof AcceptRoleTemplateInput>,
  ) => Effect.Effect<
    Role,
    | RoleTemplateNotFound
    | RoleTemplateAdditionInvalid
    | Effect.Error<ReturnType<RoleService["update"]>>
    | CommonFailure
  >
}

export const RoleTemplateService = Context.Service<RoleTemplateService>(
  "tumaata/RoleTemplateService",
)
