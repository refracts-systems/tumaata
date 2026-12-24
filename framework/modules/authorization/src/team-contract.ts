import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { CalendarDate, type DatabaseFailure, InstantString } from "../../../foundation/mod.ts"
import { Principal } from "../../auth/mod.ts"
import type {
  AuthorizationDenied,
  DutyConflictOpen,
  GrantEndsInPast,
  SelfTeamMembershipForbidden,
  TeamInUse,
  TeamMemberAlreadyAdded,
  TeamMemberNotFound,
  TeamNameTaken,
  TeamNotFound,
  TenantMembershipNotActive,
  TenantMembershipNotFound,
} from "./errors.ts"

const Uuid = Schema.String.check(Schema.isUUID())
const Scoped = { principal: Principal, tenantId: Uuid }
const TeamName = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(80))

export const Team = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  name: Schema.String,
  /** The person to ask about the team. Owning a team grants nothing. */
  owner: Schema.String,
  /** The active members who are in the team now. */
  members: Schema.Int,
})

export type Team = Schema.Schema.Type<typeof Team>

export const TeamMember = Schema.Struct({
  userAccountId: Uuid,
  /** The last day in the team (UTC); null until removed. */
  validTo: Schema.NullOr(CalendarDate),
  addedBy: Schema.String,
  addedAt: InstantString,
})

export type TeamMember = Schema.Schema.Type<typeof TeamMember>

export const CreateTeamPayload = Schema.Struct({ name: TeamName, owner: Uuid })

export const UpdateTeamPayload = Schema.Struct({
  name: Schema.optionalKey(TeamName),
  owner: Schema.optionalKey(Uuid),
})

export const AddTeamMemberPayload = Schema.Struct({
  userAccountId: Uuid,
  validTo: Schema.optionalKey(CalendarDate),
})

export const ListTeamsInput = Schema.Struct(Scoped)

export const CreateTeamInput = Schema.Struct({ ...Scoped, ...CreateTeamPayload.fields })

export const TeamInput = Schema.Struct({ ...Scoped, teamId: Uuid })

export const UpdateTeamInput = Schema.Struct({
  ...Scoped,
  teamId: Uuid,
  ...UpdateTeamPayload.fields,
})

export const AddTeamMemberInput = Schema.Struct({
  ...Scoped,
  teamId: Uuid,
  ...AddTeamMemberPayload.fields,
})

export const RemoveTeamMemberInput = Schema.Struct({
  ...Scoped,
  teamId: Uuid,
  userAccountId: Uuid,
})

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

type MemberFailure = TenantMembershipNotActive | TenantMembershipNotFound

/** Teams and their members (ADR-0171). Every change is authorized here for its principal. */
export interface TeamService {
  /** By name. */
  readonly list: (
    input: Schema.Codec.Encoded<typeof ListTeamsInput>,
  ) => Effect.Effect<ReadonlyArray<Team>, CommonFailure>
  readonly create: (
    input: Schema.Codec.Encoded<typeof CreateTeamInput>,
  ) => Effect.Effect<Team, TeamNameTaken | MemberFailure | CommonFailure>
  readonly update: (
    input: Schema.Codec.Encoded<typeof UpdateTeamInput>,
  ) => Effect.Effect<Team, TeamNotFound | TeamNameTaken | MemberFailure | CommonFailure>
  /** Refused while the team receives a role. */
  readonly remove: (
    input: Schema.Codec.Encoded<typeof TeamInput>,
  ) => Effect.Effect<void, TeamNotFound | TeamInUse | CommonFailure>
  readonly listMembers: (
    input: Schema.Codec.Encoded<typeof TeamInput>,
  ) => Effect.Effect<ReadonlyArray<TeamMember>, TeamNotFound | CommonFailure>
  readonly addMember: (
    input: Schema.Codec.Encoded<typeof AddTeamMemberInput>,
  ) => Effect.Effect<
    TeamMember,
    | TeamNotFound
    | TeamMemberAlreadyAdded
    | SelfTeamMembershipForbidden
    | DutyConflictOpen
    | GrantEndsInPast
    | MemberFailure
    | CommonFailure
  >
  readonly removeMember: (
    input: Schema.Codec.Encoded<typeof RemoveTeamMemberInput>,
  ) => Effect.Effect<void, TeamNotFound | TeamMemberNotFound | CommonFailure>
}

export const TeamService = Context.Service<TeamService>("tumaata/TeamService")
