import { assert, describe, it } from "@effect/vitest"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"

import { Database, type DatabaseService } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationDenied,
  AuthorizationService,
  type AuthorizationService as AuthorizationServiceContract,
  type CapabilityType,
} from "../../../../framework/modules/authorization/mod.ts"
import type { ActionCatalogEntry } from "../../../../framework/modules/module/mod.ts"
import { SalesTypedActionCatalog } from "../../sales/mod.ts"
import {
  makeProcessStudioService,
  ProcessCapabilities,
  ProcessCatalogEntries,
  type ProcessCatalogEntry,
  ProcessReleaseValidationFailed,
  ProcessTypedEventCatalog,
} from "../mod.ts"

const tenantId = "01930000-0000-7000-8000-000000000001"
const principal = { userAccountId: "process-studio-test", sessionId: "process-studio-session" }

const clock: Clock.Clock = {
  currentTimeMillisUnsafe: () => Date.parse("2026-09-13T12:00:00.000Z"),
  currentTimeMillis: Effect.succeed(Date.parse("2026-09-13T12:00:00.000Z")),
  currentTimeNanosUnsafe: () => 0n,
  currentTimeNanos: Effect.succeed(0n),
  monotonicTimeNanosUnsafe: () => 0n,
  monotonicTimeNanos: Effect.succeed(0n),
  sleep: () => Effect.void,
}

const database: DatabaseService = {
  query: () => Effect.die(new Error("database is not used by this Process Studio test")),
  transaction: () => Effect.die(new Error("database is not used by this Process Studio test")),
  withTransaction: (effect) => effect,
}

const unused = () => Effect.die(new Error("unused authorization operation in Process Studio test"))

const makeAuthorization = (allow: boolean): AuthorizationServiceContract => ({
  authorize: (input) => {
    // SAFETY: the test calls this double only with inputs of the shape it reads.
    const request = input as { readonly tenantId: string; readonly capability: string }

    return allow
      ? Effect.succeed({
          allowed: true as const,
          tenantId: request.tenantId,
          // SAFETY: the capabilities in this test come from its own list.
          capability: request.capability as CapabilityType,
          grant: "membership" as const,
        })
      : Effect.fail(
          new AuthorizationDenied({
            tenantId: request.tenantId,
            // SAFETY: the capabilities in this test come from its own list.
            capability: request.capability as CapabilityType,
          }),
        )
  },
  addMember: unused,
  getMember: unused,
  listMembers: unused,
  listAccessibleTenants: unused,
  listActiveMemberIds: unused,
  listTeamMemberIds: unused,
  listDirectGrants: unused,
  listCapabilityHolders: unused,
  legalEntityReach: unused,
  warehouseReach: unused,
  listEffectiveCapabilities: unused,
  suspendMember: unused,
  activateMember: unused,
  removeMember: unused,
  grant: unused,
})

const coreEntries: ReadonlyArray<ProcessCatalogEntry> = [
  ...SalesTypedActionCatalog,
  ...ProcessTypedEventCatalog,
]

const requestPickup: ActionCatalogEntry = {
  ...SalesTypedActionCatalog[0],
  id: "courier.pickup.request",
  owningDomain: "courier",
  title: "Request a pickup",
}

const provideStudio = (allow: boolean, entries = coreEntries) =>
  makeProcessStudioService.pipe(
    Effect.provideService(ProcessCatalogEntries, entries),
    Effect.provideService(AuthorizationService, makeAuthorization(allow)),
    Effect.provideService(Database, database),
    Effect.provideService(Clock.Clock, clock),
  )

describe("Process Studio service", () => {
  it.effect("discovers public catalog entries and validates exact references", () =>
    Effect.gen(function* () {
      const service = yield* provideStudio(true)

      const catalog = yield* service.listCatalog({
        principal,
        tenantId,
        limit: 200,
      })

      assert.isTrue(catalog.length > 0)
      assert.isTrue(catalog.every((entry) => entry.stability === "PUBLIC"))
      assert.isTrue(catalog.some((entry) => entry.id === "sales.order.confirm"))

      const validation = yield* service.validateDefinition({
        principal,
        tenantId,
        definitionId: "01930000-0000-7000-8000-000000000002",
        definitionVersion: 1,
        catalogVersion: 1,
        references: [{ kind: "DomainAction", id: "sales.order.confirm", version: 1 }],
      })

      assert.strictEqual(validation.status, "VALIDATED")
      assert.deepStrictEqual(validation.references, [
        { kind: "DomainAction", id: "sales.order.confirm", version: 1 },
      ])
    }),
  )

  it.effect("offers the steps of an extension only while it is installed", () =>
    Effect.gen(function* () {
      const definition = {
        principal,
        tenantId,
        definitionId: "01930000-0000-7000-8000-000000000003",
        definitionVersion: 1,
        catalogVersion: 1,
        references: [{ kind: "DomainAction", id: requestPickup.id, version: 1 }],
      } as const

      const installed = yield* provideStudio(true, [...coreEntries, requestPickup])
      const catalog = yield* installed.listCatalog({ principal, tenantId, limit: 200 })
      const validation = yield* installed.validateDefinition(definition)

      assert.deepStrictEqual(
        catalog.filter((entry) => entry.owningDomain === "courier").map((entry) => entry.title),
        ["Request a pickup"],
      )
      assert.strictEqual(validation.status, "VALIDATED")

      const removed = yield* provideStudio(true)
      const error = yield* Effect.flip(removed.validateDefinition(definition))

      assert.instanceOf(error, ProcessReleaseValidationFailed)
    }),
  )

  it.effect("denies Process Studio reads before touching persistence", () =>
    Effect.gen(function* () {
      const service = yield* provideStudio(false)

      const error = yield* Effect.flip(
        service.listCatalog({
          principal,
          tenantId,
          limit: 1,
        }),
      )

      assert.instanceOf(error, AuthorizationDenied)
      assert.strictEqual(error.capability, ProcessCapabilities.catalogRead)
    }),
  )
})
