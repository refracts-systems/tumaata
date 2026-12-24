import { assert } from "@effect/vitest"
import * as Effect from "effect/Effect"
import type { Sql } from "postgres"

import { Database, uuidv7 } from "../../framework/foundation/mod.ts"
import { makePostgresDatabase, runMigrations } from "../../framework/platform/mod.ts"
import {
  AuthorizationService,
  type CapabilityType,
  makeAuthorizationService,
  makeRoleService,
  makeTeamService,
} from "../../framework/modules/authorization/mod.ts"

type Access = "membership" | "role" | "team" | "denied"

/** A tenant with active members and the live access services. */
export const accessFixture = Effect.fnUntraced(function* <Name extends string>(
  client: Sql,
  names: ReadonlyArray<Name>,
) {
  yield* runMigrations(client)
  const database = makePostgresDatabase(client)

  const authorization = yield* makeAuthorizationService.pipe(
    Effect.provideService(Database, database),
  )

  const roles = yield* makeRoleService.pipe(
    Effect.provideService(Database, database),
    Effect.provideService(AuthorizationService, authorization),
  )

  const teams = yield* makeTeamService.pipe(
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
    assert.strictEqual(effective.includes(capability), how !== "denied")

    return how
  })

  return { database, authorization, roles, teams, tenantId, people, allow, as, access }
})
