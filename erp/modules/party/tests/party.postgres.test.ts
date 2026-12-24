import { assert, it } from "@effect/vitest"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as TestClock from "effect/testing/TestClock"
import type { Sql } from "postgres"

import { Database, uuidv7 } from "../../../../framework/foundation/mod.ts"
import {
  makePostgresDatabase,
  runMigrations,
  WebCryptoLive,
} from "../../../../framework/platform/mod.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { makeAuthService } from "../../../../framework/modules/auth/mod.ts"
import {
  AuthorizationService,
  makeAuthorizationTestLayer,
} from "../../../../framework/modules/authorization/mod.ts"
import {
  makeUserAccountService,
  UserAccountService,
} from "../../../../framework/modules/identity/mod.ts"
import { makeMessagingService } from "../../../../framework/modules/messaging/mod.ts"
import {
  BranchAlreadyExists,
  ExternalIdentifierAlreadyAssigned,
  LegalEntityAlreadyExists,
  LegalEntityNotFound,
  makePartyService,
  OrganizationRequired,
  PartyCapabilities,
  PartyCreatedEvent,
  PartyEventPublisher,
  PartyRelationshipAlreadyExists,
  PartyRelationshipNotFound,
  PartyRelationshipRoleNotAssigned,
  PartyRepresentationAlreadyExists,
  PartyRepresentationNotFound,
} from "../mod.ts"
import { postgresCode, postgresConstraint } from "../../../../tests/support/postgres-error.ts"

const databaseUrl = process.env["DATABASE_URL"]

const postgresFailure = <A>(effect: () => Promise<A>) =>
  Effect.tryPromise({ try: effect, catch: (cause) => cause }).pipe(Effect.flip)

const waitForDocumentPartyLocks = (client: Sql) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const [activity] = yield* Effect.promise(
        () => client<{ waiting: string }[]>`
          select count(*)::text as waiting from pg_stat_activity
          where datname = current_database() and pid <> pg_backend_pid()
            and query like '%document_party_lock_probe%' and wait_event_type = 'Lock'
        `,
      )

      if (activity?.waiting === "2") return true

      yield* TestClock.withLive(Effect.sleep("25 millis"))
    }

    return false
  })

it.effect.skipIf(databaseUrl === undefined)(
  "enforces scoped external identifier uniqueness in PostgreSQL",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const database = makePostgresDatabase(client)

        const userAccountService = yield* makeUserAccountService.pipe(
          Effect.provideService(Database, database),
        )

        const auth = yield* makeAuthService.pipe(
          Effect.provideService(Database, database),
          Effect.provide(WebCryptoLive),
          Effect.provideService(UserAccountService, userAccountService),
        )

        const principal = { userAccountId: "party-integration", sessionId: "session" }
        const tenant = yield* auth.createTenant({ slug: `party-${uuidv7()}` })
        yield* Effect.gen(function* () {
          const authorization = yield* AuthorizationService

          const messaging = yield* makeMessagingService.pipe(
            Effect.provideService(Database, database),
          )

          const party = yield* makePartyService.pipe(
            Effect.provideService(Database, database),
            Effect.provideService(AuthorizationService, authorization),
            Effect.provideService(PartyEventPublisher, { append: messaging.append }),
          )

          const first = yield* party.create({
            principal,
            tenantId: tenant.id,
            kind: "organization",
            name: "First",
          })

          const [createdEvent] = yield* Effect.promise(
            () =>
              client<
                {
                  event_type: string
                  event_version: number
                  aggregate_type: string
                  aggregate_id: string
                  payload: { partyId: string; kind: string }
                }[]
              >`
              select event_type, event_version, aggregate_type, aggregate_id, payload
              from messaging.event_outbox
              where tenant_id = ${tenant.id}
                and event_type = ${PartyCreatedEvent.id}
                and aggregate_id = ${first.id}
            `,
          )

          assert.deepStrictEqual(createdEvent, {
            event_type: PartyCreatedEvent.id,
            event_version: PartyCreatedEvent.version,
            aggregate_type: PartyCreatedEvent.aggregateType,
            aggregate_id: first.id,
            payload: { partyId: first.id, kind: "organization" },
          })

          const second = yield* party.create({
            principal,
            tenantId: tenant.id,
            kind: "organization",
            name: "Second",
          })

          const identifier = {
            principal,
            tenantId: tenant.id,
            partyId: first.id,
            provider: "GS1",
            scheme: "GLN",
            scope: "global",
            value: "1234567890123",
          }

          yield* party.attachIdentifier(identifier)
          assert.instanceOf(
            yield* Effect.flip(party.attachIdentifier({ ...identifier, partyId: second.id })),
            ExternalIdentifierAlreadyAssigned,
          )

          const invalidProvider = yield* postgresFailure(
            () =>
              client`
              insert into party.party_identifiers
                (tenant_id, party_id, provider, scheme, scope, value)
              values
                (${tenant.id}, ${first.id}, ' gs1 ', 'GLN', 'global', ${uuidv7()})
            `,
          )

          assert.strictEqual(postgresCode(invalidProvider), "23514")
          assert.strictEqual(
            postgresConstraint(invalidProvider),
            "party_identifiers_provider_check",
          )

          const invalidScheme = yield* postgresFailure(
            () =>
              client`
              insert into party.party_identifiers
                (tenant_id, party_id, provider, scheme, scope, value)
              values
                (${tenant.id}, ${first.id}, 'GS1', ' gln ', 'global', ${uuidv7()})
            `,
          )

          assert.strictEqual(postgresCode(invalidScheme), "23514")
          assert.strictEqual(postgresConstraint(invalidScheme), "party_identifiers_scheme_check")

          const invalidScope = yield* postgresFailure(
            () =>
              client`
              insert into party.party_identifiers
                (tenant_id, party_id, provider, scheme, scope, value)
              values
                (${tenant.id}, ${first.id}, 'GS1', 'GLN', ' ', ${uuidv7()})
            `,
          )

          assert.strictEqual(postgresCode(invalidScope), "23514")
          assert.strictEqual(postgresConstraint(invalidScope), "party_identifiers_scope_check")

          const invalidValue = yield* postgresFailure(
            () =>
              client`
              insert into party.party_identifiers
                (tenant_id, party_id, provider, scheme, scope, value)
              values
                (${tenant.id}, ${first.id}, 'GS1', 'GLN', 'global', ${` ${uuidv7()} `})
            `,
          )

          assert.strictEqual(postgresCode(invalidValue), "23514")
          assert.strictEqual(postgresConstraint(invalidValue), "party_identifiers_value_check")
        }).pipe(
          Effect.provide(
            makeAuthorizationTestLayer([
              {
                userAccountId: principal.userAccountId,
                tenantId: tenant.id,
                capability: "party.create",
              },
              {
                userAccountId: principal.userAccountId,
                tenantId: tenant.id,
                capability: "party.party_identifier.attach",
              },
            ]),
          ),
        )
      }),
    ),
)

it.effect.skipIf(databaseUrl === undefined)(
  "enforces legal entity ownership and branch uniqueness in PostgreSQL",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const database = makePostgresDatabase(client)

        const userAccountService = yield* makeUserAccountService.pipe(
          Effect.provideService(Database, database),
        )

        const auth = yield* makeAuthService.pipe(
          Effect.provideService(Database, database),
          Effect.provide(WebCryptoLive),
          Effect.provideService(UserAccountService, userAccountService),
        )

        const principal = { userAccountId: "scope-integration", sessionId: "session" }

        const tenant = yield* auth.createTenant({
          slug: `scope-${uuidv7()}`,
          timezone: "UTC",
        })

        const otherTenant = yield* auth.createTenant({
          slug: `scope-other-${uuidv7()}`,
          timezone: "UTC",
        })

        const authorizationLayer = makeAuthorizationTestLayer([
          {
            userAccountId: principal.userAccountId,
            tenantId: tenant.id,
            capability: "party.create",
          },
          {
            userAccountId: principal.userAccountId,
            tenantId: tenant.id,
            capability: PartyCapabilities.partyRead,
          },
          {
            userAccountId: principal.userAccountId,
            tenantId: otherTenant.id,
            capability: PartyCapabilities.partyRead,
          },
          {
            userAccountId: principal.userAccountId,
            tenantId: tenant.id,
            capability: "party.legal_entity.create",
          },
          {
            userAccountId: principal.userAccountId,
            tenantId: tenant.id,
            capability: "party.branch.create",
          },
          {
            userAccountId: principal.userAccountId,
            tenantId: tenant.id,
            capability: "party.party_role.assign",
          },
          {
            userAccountId: principal.userAccountId,
            tenantId: tenant.id,
            capability: "party.party_relationship.create",
          },
          {
            userAccountId: principal.userAccountId,
            tenantId: tenant.id,
            capability: PartyCapabilities.partyRelationshipRead,
          },
          {
            userAccountId: principal.userAccountId,
            tenantId: otherTenant.id,
            capability: PartyCapabilities.partyRelationshipRead,
          },
          {
            userAccountId: principal.userAccountId,
            tenantId: tenant.id,
            capability: "party.party_identifier.attach",
          },
        ])

        yield* Effect.gen(function* () {
          const authorization = yield* AuthorizationService

          const party = yield* makePartyService.pipe(
            Effect.provideService(Database, database),
            Effect.provideService(AuthorizationService, authorization),
          )

          const organization = yield* party.create({
            principal,
            tenantId: tenant.id,
            kind: "organization",
            name: "Scope Organization",
          })

          const person = yield* party.create({
            principal,
            tenantId: tenant.id,
            kind: "person",
            name: "Scope Person",
          })

          const secondOrganization = yield* party.create({
            principal,
            tenantId: tenant.id,
            kind: "organization",
            name: "Second Scope Organization",
          })

          const legalEntity = yield* party.createLegalEntity({
            principal,
            tenantId: tenant.id,
            organizationId: organization.id,
          })

          assert.deepStrictEqual(
            yield* party.getLegalEntity({
              principal,
              tenantId: tenant.id,
              legalEntityId: legalEntity.id,
            }),
            legalEntity,
          )
          assert.instanceOf(
            yield* Effect.flip(
              party.getLegalEntity({
                principal,
                tenantId: otherTenant.id,
                legalEntityId: legalEntity.id,
              }),
            ),
            LegalEntityNotFound,
          )

          const locked = yield* Deferred.make<void>()
          const release = yield* Deferred.make<void>()

          const lockFiber = yield* database
            .withTransaction(
              Effect.gen(function* () {
                const names = yield* party.lockDocumentParties({
                  principal,
                  tenantId: tenant.id,
                  legalEntityId: legalEntity.id,
                  counterpartyId: person.id,
                })

                yield* Deferred.succeed(locked, undefined)
                yield* Deferred.await(release)

                return names
              }),
            )
            .pipe(Effect.forkChild)

          yield* Deferred.await(locked)
          let updateStarted = false
          let updateFinished = false

          const updateFiber = yield* Effect.sync(() => {
            updateStarted = true
          }).pipe(
            Effect.andThen(
              Effect.promise(
                () =>
                  client`update party.parties /* document_party_lock_probe */ set name = 'Changed Person' where id = ${person.id}`,
              ),
            ),
            Effect.tap(() =>
              Effect.sync(() => {
                updateFinished = true
              }),
            ),
            Effect.forkChild,
          )

          const issuerUpdateFiber = yield* Effect.promise(
            () =>
              client`update party.parties /* document_party_lock_probe */ set name = 'Scope Issuer Updated' where id = ${organization.id}`,
          ).pipe(Effect.forkChild)

          const waitingForLock = yield* waitForDocumentPartyLocks(client)

          assert.isTrue(updateStarted)
          assert.isTrue(waitingForLock)
          assert.isFalse(updateFinished)
          yield* Deferred.succeed(release, undefined)

          const names = yield* Fiber.join(lockFiber)
          yield* Fiber.join(updateFiber)
          yield* Fiber.join(issuerUpdateFiber)
          assert.strictEqual(names.issuer.name, "Scope Organization")
          assert.strictEqual(names.counterparty.name, "Scope Person")
          assert.isTrue(updateFinished)

          const secondLegalEntity = yield* party.createLegalEntity({
            principal,
            tenantId: tenant.id,
            organizationId: secondOrganization.id,
          })

          const scopedIdentifier = {
            principal,
            tenantId: tenant.id,
            provider: "GLEIF",
            scheme: "LEI",
            scope: "registry",
            value: "5493001KJTIIGC8Y1R12",
          }

          const firstIdentifier = yield* party.attachIdentifier({
            ...scopedIdentifier,
            partyId: organization.id,
            legalEntityId: legalEntity.id,
          })

          const secondIdentifier = yield* party.attachIdentifier({
            ...scopedIdentifier,
            partyId: secondOrganization.id,
            legalEntityId: secondLegalEntity.id,
          })

          assert.strictEqual(firstIdentifier.legalEntityId, legalEntity.id)
          assert.strictEqual(secondIdentifier.legalEntityId, secondLegalEntity.id)
          assert.instanceOf(
            yield* Effect.flip(
              party.attachIdentifier({
                ...scopedIdentifier,
                partyId: organization.id,
                legalEntityId: legalEntity.id,
              }),
            ),
            ExternalIdentifierAlreadyAssigned,
          )
          assert.instanceOf(
            yield* Effect.flip(
              party.createRelationship({
                principal,
                tenantId: tenant.id,
                partyId: person.id,
                legalEntityId: legalEntity.id,
                kind: "supplier",
              }),
            ),
            PartyRelationshipRoleNotAssigned,
          )
          yield* party.assignRole({
            principal,
            tenantId: tenant.id,
            partyId: organization.id,
            role: "customer",
          })

          const relationship = yield* party.createRelationship({
            principal,
            tenantId: tenant.id,
            partyId: organization.id,
            legalEntityId: legalEntity.id,
            kind: "customer",
          })

          const relatedRelationship = yield* party.createRelationship({
            principal,
            tenantId: tenant.id,
            partyId: organization.id,
            legalEntityId: secondLegalEntity.id,
            kind: "customer",
          })

          yield* party.assignRole({
            principal,
            tenantId: tenant.id,
            partyId: secondOrganization.id,
            role: "customer",
          })
          yield* party.createRelationship({
            principal,
            tenantId: tenant.id,
            partyId: secondOrganization.id,
            legalEntityId: legalEntity.id,
            kind: "customer",
          })
          assert.strictEqual(relationship.active, true)

          const graphPaths = yield* party.findRelatedPartyPaths({
            principal,
            tenantId: tenant.id,
            sourcePartyId: organization.id,
            limit: 10,
          })

          const baseline = yield* Effect.promise(
            () =>
              client<
                {
                  tenant_id: string
                  source_party_id: string
                  target_party_id: string
                  legal_entity_id: string
                  relationship_id: string
                  relationship_kind: "customer" | "supplier" | "employee" | "partner"
                  depth: number
                }[]
              >`
              select
                relationship.tenant_id,
                relationship.party_id as source_party_id,
                entity.organization_party_id as target_party_id,
                relationship.legal_entity_id,
                relationship.id as relationship_id,
                relationship.kind as relationship_kind,
                2 as depth
              from party.party_relationships as relationship
              join party.legal_entities as entity
                on entity.tenant_id = relationship.tenant_id
               and entity.id = relationship.legal_entity_id
              where relationship.tenant_id = ${tenant.id}
                and relationship.party_id = ${organization.id}
                and relationship.active
                and entity.organization_party_id <> ${organization.id}
              order by relationship.legal_entity_id, relationship.id
              limit 10
            `,
          )

          assert.deepStrictEqual(
            graphPaths,
            baseline.map((row) => ({
              tenantId: row.tenant_id,
              sourcePartyId: row.source_party_id,
              targetPartyId: row.target_party_id,
              legalEntityId: row.legal_entity_id,
              relationshipId: row.relationship_id,
              relationshipKind: row.relationship_kind,
              depth: 2 as const,
            })),
          )

          const limitedGraphPaths = yield* party.findRelatedPartyPaths({
            principal,
            tenantId: tenant.id,
            sourcePartyId: organization.id,
            limit: 1,
          })

          assert.strictEqual(limitedGraphPaths.length, 1)
          assert.isFalse(graphPaths.some((path) => path.targetPartyId === organization.id))

          const projectedPaths = yield* Effect.promise(
            () =>
              client<{ source_party_id: string; target_party_id: string }[]>`
              select source_party_id, target_party_id
              from party.related_party_paths
              where tenant_id = ${tenant.id}
                and source_party_id = ${organization.id}
              order by legal_entity_id, relationship_id
            `,
          )

          assert.deepStrictEqual(projectedPaths, [
            {
              source_party_id: organization.id,
              target_party_id: secondOrganization.id,
            },
          ])
          assert.deepStrictEqual(
            yield* party.findRelatedPartyPaths({
              principal,
              tenantId: otherTenant.id,
              sourcePartyId: organization.id,
              limit: 10,
            }),
            [],
          )

          const explain = yield* Effect.promise(
            () =>
              client<{ "QUERY PLAN": unknown }[]>`
              explain (analyze, buffers, format json)
              select
                tenant_id,
                source_party_id,
                target_party_id,
                legal_entity_id,
                relationship_id,
                relationship_kind,
                depth
              from party.related_party_paths
              where tenant_id = ${tenant.id}
                and source_party_id = ${organization.id}
              order by depth, legal_entity_id, relationship_id
              limit 10
            `,
          )

          const explainPlan = explain[0]?.["QUERY PLAN"]
          const explainRoot = Array.isArray(explainPlan) ? explainPlan[0] : undefined
          assert.strictEqual(explainRoot?.Plan?.["Node Type"], "Limit")
          assert.isAtMost(explainRoot?.Plan?.["Actual Rows"] ?? Number.POSITIVE_INFINITY, 10)
          assert.isTrue(JSON.stringify(explainPlan).includes("Execution Time"))
          assert.deepStrictEqual(graphPaths, [
            {
              tenantId: tenant.id,
              sourcePartyId: organization.id,
              targetPartyId: secondOrganization.id,
              legalEntityId: secondLegalEntity.id,
              relationshipId: relatedRelationship.id,
              relationshipKind: "customer",
              depth: 2,
            },
          ])
          assert.deepStrictEqual(
            yield* party.getRelationship({
              principal,
              tenantId: tenant.id,
              relationshipId: relationship.id,
            }),
            relationship,
          )
          assert.instanceOf(
            yield* Effect.flip(
              party.getRelationship({
                principal,
                tenantId: otherTenant.id,
                relationshipId: relationship.id,
              }),
            ),
            PartyRelationshipNotFound,
          )
          assert.instanceOf(
            yield* Effect.flip(
              party.createRelationship({
                principal,
                tenantId: tenant.id,
                partyId: organization.id,
                legalEntityId: legalEntity.id,
                kind: "customer",
              }),
            ),
            PartyRelationshipAlreadyExists,
          )
          assert.instanceOf(
            yield* Effect.flip(
              party.createLegalEntity({
                principal,
                tenantId: tenant.id,
                organizationId: organization.id,
              }),
            ),
            LegalEntityAlreadyExists,
          )
          assert.instanceOf(
            yield* Effect.flip(
              party.createLegalEntity({
                principal,
                tenantId: tenant.id,
                organizationId: person.id,
              }),
            ),
            OrganizationRequired,
          )

          const invalidLegalEntity = yield* postgresFailure(
            () =>
              client`
              insert into party.legal_entities (tenant_id, organization_party_id)
              values (${tenant.id}, ${person.id})
            `,
          )

          assert.strictEqual(postgresCode(invalidLegalEntity), "23514")
          assert.strictEqual(
            postgresConstraint(invalidLegalEntity),
            "legal_entities_organization_party_kind_check",
          )

          const invalidPartyKindChange = yield* postgresFailure(
            () =>
              client`
              update party.parties set kind = 'person'
              where tenant_id = ${tenant.id} and id = ${organization.id}
            `,
          )

          assert.strictEqual(postgresCode(invalidPartyKindChange), "23514")
          assert.strictEqual(
            postgresConstraint(invalidPartyKindChange),
            "legal_entities_organization_party_kind_check",
          )

          const branch = yield* party.createBranch({
            principal,
            tenantId: tenant.id,
            legalEntityId: legalEntity.id,
            name: "Jakarta",
            timezone: "Asia/Jakarta",
            localTaxRegistration: "TAX-JKT-001",
            dedicatedJournalCode: "JKT-OPS",
          })

          assert.strictEqual(branch.timezone, "Asia/Jakarta")
          assert.strictEqual(branch.localTaxRegistration, "TAX-JKT-001")
          assert.strictEqual(branch.dedicatedJournalCode, "JKT-OPS")

          const directory = yield* party.list({
            principal,
            tenantId: tenant.id,
            search: "Scope",
            kind: "organization",
          })

          assert.deepStrictEqual(
            directory.map(({ party }) => party.id),
            [organization.id, secondOrganization.id],
          )
          assert.deepStrictEqual(yield* party.list({ principal, tenantId: otherTenant.id }), [])

          // What people type is text, not a pattern.
          for (const search of ["%", "S_ope", "\\"]) {
            assert.deepStrictEqual(
              yield* party.list({ principal, tenantId: tenant.id, search }),
              [],
            )
          }

          const detail = yield* party.getDetail({
            principal,
            tenantId: tenant.id,
            partyId: organization.id,
          })

          assert.deepStrictEqual(detail.roles, ["customer"])
          assert.strictEqual(detail.legalEntity?.id, legalEntity.id)
          assert.deepStrictEqual(detail.branches, [branch])
          assert.deepStrictEqual(detail.identifiers, [firstIdentifier])
          assert.deepStrictEqual(
            detail.relationships.map(({ id }) => id).sort(),
            [relationship.id, relatedRelationship.id].sort(),
          )

          assert.instanceOf(
            yield* Effect.flip(
              party.createBranch({
                principal,
                tenantId: tenant.id,
                legalEntityId: legalEntity.id,
                name: "Jakarta",
              }),
            ),
            BranchAlreadyExists,
          )
        }).pipe(Effect.provide(authorizationLayer))
      }),
    ),
)

it.effect.skipIf(databaseUrl === undefined)(
  "enforces identity-party representation scope in PostgreSQL",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const database = makePostgresDatabase(client)

        const userAccountService = yield* makeUserAccountService.pipe(
          Effect.provideService(Database, database),
        )

        const auth = yield* makeAuthService.pipe(
          Effect.provideService(Database, database),
          Effect.provide(WebCryptoLive),
          Effect.provideService(UserAccountService, userAccountService),
        )

        const principal = { userAccountId: "representation-admin", sessionId: "session" }
        const tenant = yield* auth.createTenant({ slug: `representation-${uuidv7()}` })

        const userAccount = yield* userAccountService.create({
          email: `representation-${uuidv7()}@example.test`,
        })

        const authorizationLayer = makeAuthorizationTestLayer([
          {
            userAccountId: principal.userAccountId,
            tenantId: tenant.id,
            capability: PartyCapabilities.partyCreate,
          },
          {
            userAccountId: principal.userAccountId,
            tenantId: tenant.id,
            capability: PartyCapabilities.partyRead,
          },
          {
            userAccountId: principal.userAccountId,
            tenantId: tenant.id,
            capability: PartyCapabilities.partyRepresentationCreate,
          },
          {
            userAccountId: principal.userAccountId,
            tenantId: tenant.id,
            capability: PartyCapabilities.partyRepresentationActivate,
          },
          {
            userAccountId: principal.userAccountId,
            tenantId: tenant.id,
            capability: PartyCapabilities.partyRepresentationDeactivate,
          },
        ])

        yield* Effect.gen(function* () {
          const authorization = yield* AuthorizationService

          const party = yield* makePartyService.pipe(
            Effect.provideService(Database, database),
            Effect.provideService(AuthorizationService, authorization),
          )

          const representedParty = yield* party.create({
            principal,
            tenantId: tenant.id,
            kind: "organization",
            name: "Represented Organization",
          })

          const input = {
            principal,
            tenantId: tenant.id,
            userAccountId: userAccount.id,
            partyId: representedParty.id,
            kind: "representative",
          }

          const representation = yield* party.createPartyRepresentation(input)
          assert.strictEqual(representation.active, true)

          const blankKind = yield* postgresFailure(
            () =>
              client`
              insert into party.party_representations
                (tenant_id, user_account_id, party_id, kind)
              values (${tenant.id}, ${userAccount.id}, ${representedParty.id}, '   ')
            `,
          )

          assert.strictEqual(postgresCode(blankKind), "23514")
          assert.strictEqual(postgresConstraint(blankKind), "party_representations_kind_check")
          assert.instanceOf(
            yield* Effect.flip(party.createPartyRepresentation(input)),
            PartyRepresentationAlreadyExists,
          )

          const inactive = yield* party.setPartyRepresentationActive({
            principal,
            tenantId: tenant.id,
            representationId: representation.id,
            active: false,
          })

          assert.strictEqual(inactive.active, false)

          const detail = yield* party.getDetail({
            principal,
            tenantId: tenant.id,
            partyId: representedParty.id,
          })

          assert.deepStrictEqual(detail.representations, [inactive])
          assert.instanceOf(
            yield* Effect.flip(
              party.setPartyRepresentationActive({
                principal,
                tenantId: tenant.id,
                representationId: "00000000-0000-0000-0000-000000000000",
                active: true,
              }),
            ),
            PartyRepresentationNotFound,
          )
        }).pipe(Effect.provide(authorizationLayer))
      }),
    ),
)
