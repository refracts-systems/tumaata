import { assert } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type { Sql } from "postgres"

import { Database, uuidv7 } from "../../framework/foundation/mod.ts"
import { makePostgresDatabase } from "../../framework/platform/mod.ts"
import { InventoryGrantWarehousesLive } from "../../erp/modules/inventory/mod.ts"
import { PartyGrantLegalEntitiesLive } from "../../erp/modules/party/mod.ts"
import { MemberManagersLive } from "../../erp/runtime/adapters/access-review-managers.ts"
import { IdentityMembershipAccessLive } from "../../erp/runtime/adapters/identity-membership-access.ts"
import { applicationEvents } from "../../erp/runtime/application-events.ts"
import { applicationReportRules } from "../../erp/runtime/application-reports.ts"
import {
  ApplicationEvents,
  ApplicationReportRules,
  ApplicationService,
  ApplicationsLive,
  AuthorizationService,
  type CapabilityType,
  makeAuthorizationService,
  makeAccessRequestService,
  makeAccessReviewService,
  makeDutyRuleService,
  makeEmergencyAccessService,
  makeRoleService,
  makeRoleTemplateService,
  RoleService,
  makeTeamService,
} from "../../framework/modules/authorization/mod.ts"

import {
  makeMembershipManagerService,
  MembershipManagerService,
} from "../../framework/modules/identity/mod.ts"

type Access = "membership" | "role" | "team" | "application" | "denied"

const GrantPlacesLive = Layer.merge(PartyGrantLegalEntitiesLive, InventoryGrantWarehousesLive)

/** A tenant with active members and the live access services. */
export const accessFixture = Effect.fnUntraced(function* <Name extends string>(
  client: Sql,
  names: ReadonlyArray<Name>,
) {
  const database = makePostgresDatabase(client)

  const authorization = yield* makeAuthorizationService.pipe(
    Effect.provideService(Database, database),
  )

  const roles = yield* makeRoleService.pipe(
    Effect.provide(GrantPlacesLive),
    Effect.provideService(Database, database),
    Effect.provideService(AuthorizationService, authorization),
  )

  const emergencies = yield* makeEmergencyAccessService.pipe(
    Effect.provide(GrantPlacesLive),
    Effect.provideService(Database, database),
    Effect.provideService(AuthorizationService, authorization),
  )

  const templates = yield* makeRoleTemplateService.pipe(
    Effect.provideService(RoleService, roles),
    Effect.provideService(Database, database),
    Effect.provideService(AuthorizationService, authorization),
  )

  const managers = yield* makeMembershipManagerService.pipe(
    Effect.provide(IdentityMembershipAccessLive),
    Effect.provideService(Database, database),
    Effect.provideService(AuthorizationService, authorization),
  )

  const reviews = yield* makeAccessReviewService.pipe(
    Effect.provide(MemberManagersLive),
    Effect.provideService(MembershipManagerService, managers),
    Effect.provideService(Database, database),
    Effect.provideService(AuthorizationService, authorization),
  )

  const requests = yield* makeAccessRequestService.pipe(
    Effect.provide(Layer.merge(GrantPlacesLive, MemberManagersLive)),
    Effect.provideService(MembershipManagerService, managers),
    Effect.provideService(Database, database),
    Effect.provideService(AuthorizationService, authorization),
  )

  const duties = yield* makeDutyRuleService.pipe(
    Effect.provide(GrantPlacesLive),
    Effect.provideService(Database, database),
    Effect.provideService(AuthorizationService, authorization),
  )

  const teams = yield* makeTeamService.pipe(
    Effect.provideService(Database, database),
    Effect.provideService(AuthorizationService, authorization),
  )

  const applications = yield* ApplicationService.pipe(
    Effect.provide(ApplicationsLive.pipe(Layer.provide(PartyGrantLegalEntitiesLive))),
    Effect.provideService(ApplicationEvents, { offered: applicationEvents, sending: true }),
    Effect.provideService(ApplicationReportRules, applicationReportRules),
    Effect.provideService(Database, database),
    Effect.provideService(AuthorizationService, authorization),
  )

  const tenantId = uuidv7()
  // SAFETY: every name of the list gets an id.
  const people = Object.fromEntries(names.map((name) => [name, uuidv7()])) as Record<Name, string>

  yield* Effect.promise(async () => {
    await client`insert into auth.tenants (id, slug) values (${tenantId}, 'access')`

    for (const name of names) {
      await client`insert into identity.user_accounts (id, email)
        values (${people[name]}, ${`${name}@access.test`})`
    }
  })

  for (const name of names) {
    yield* authorization.addMember({ tenantId, userAccountId: people[name] })
  }

  const allow = (userAccountId: string, capabilities: ReadonlyArray<CapabilityType>) =>
    Effect.forEach(capabilities, (capability) =>
      authorization.grant({ tenantId, userAccountId, capability }),
    )

  const as = (userAccountId: string) => ({
    principal: { userAccountId, sessionId: "access-session" },
    tenantId,
  })

  /** How a person holds a capability; every read has to agree on whether they do. */
  const access = Effect.fnUntraced(function* (userAccountId: string, capability: CapabilityType) {
    const how = yield* authorization.authorize({ ...as(userAccountId), capability }).pipe(
      Effect.map(({ grant }): Access => grant),
      Effect.catchTag("AuthorizationDenied", () => Effect.succeed<Access>("denied")),
    )

    const holders = yield* authorization.listCapabilityHolders({ tenantId, capability })
    const effective = yield* authorization.listEffectiveCapabilities({ tenantId, userAccountId })
    assert.strictEqual(holders.includes(userAccountId), how !== "denied")
    assert.strictEqual(effective.tenant.includes(capability), how !== "denied")

    return how
  })

  const addLegalEntity = Effect.promise(async () => {
    const [organizationId, legalEntityId] = [uuidv7(), uuidv7()]
    await client`insert into party.parties (id, tenant_id, kind, name)
      values (${organizationId}, ${tenantId}, 'organization', 'PT Contoh')`
    await client`insert into party.legal_entities (id, tenant_id, organization_party_id)
      values (${legalEntityId}, ${tenantId}, ${organizationId})`

    return legalEntityId
  })

  return {
    database,
    authorization,
    roles,
    duties,
    emergencies,
    templates,
    managers,
    reviews,
    requests,
    teams,
    applications,
    tenantId,
    people,
    allow,
    as,
    access,
    addLegalEntity,
  }
})
