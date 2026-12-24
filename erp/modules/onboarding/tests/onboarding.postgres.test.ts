import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type { Sql } from "postgres"

import { Database, DatabaseFailure } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  makeAuthorizationTestLayer,
} from "../../../../framework/modules/authorization/mod.ts"
import { makeMessagingService } from "../../../../framework/modules/messaging/mod.ts"
import { makePostgresDatabase, runMigrations } from "../../../../framework/platform/mod.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { GeneralLedgerService, type GeneralLedgerServiceContract } from "../../accounting/mod.ts"
import { InventoryCapabilities, StockKeepingLive } from "../../inventory/mod.ts"
import {
  ProductCapabilities,
  ProductLive,
  ProductService,
  type ProductServiceContract,
} from "../../product/mod.ts"
import { SalesDocumentService, type SalesDocumentServiceContract } from "../../sales/mod.ts"
import { SettlementService, type SettlementServiceContract } from "../../settlement/mod.ts"
import { XlsxReaderLive } from "../../../runtime/spreadsheet/xlsx-reader.ts"
import { unusedService } from "../../../../tests/support/unused-service.ts"
import { BillingOpeningService, type BillingOpeningServiceContract } from "../../billing/mod.ts"
import {
  makePartyContactsTestLayer,
  makePartyService,
  PartyCapabilities,
  PartyEventPublisher,
  PartyService,
  type PartyServiceContract,
} from "../../party/mod.ts"
import {
  makeOnboardingService,
  OnboardingCapabilities,
  PartyMappingRevision,
  ProductMappingRevision,
  type OnboardingServiceContract,
} from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]

const principal = { userAccountId: "onboarding-integration", sessionId: "session" }

const csv = (...lines: ReadonlyArray<string>) => ["source_id,kind,name,role", ...lines].join("\n")

const base = [
  "C-1,organization,PT Maju Jaya,customer",
  "C-2,organization,CV Sumber Rejeki,supplier",
  "C-3,person,Budi Santoso,customer",
]

const counts = (client: Sql, tenantId: string) =>
  Effect.promise(async () => {
    const [row] = await client<
      { parties: number; events: number; identities: number; applied: number }[]
    >`
      select
        (select count(*)::int from party.parties where tenant_id = ${tenantId}) as parties,
        (select count(*)::int from messaging.event_outbox
          where tenant_id = ${tenantId} and event_type = 'party.created') as events,
        (select count(*)::int from onboarding.source_identities
          where tenant_id = ${tenantId}) as identities,
        (select count(*)::int from onboarding.import_rows
          where tenant_id = ${tenantId} and status = 'applied') as applied
    `

    return row!
  })

/** A tenant, grants for the operator, and the real services on a freshly migrated database. */
const withServices = <A, E>(
  use: (services: {
    readonly client: Sql
    readonly tenantId: string
    readonly onboarding: OnboardingServiceContract
    readonly party: PartyServiceContract
    readonly products: ProductServiceContract
  }) => Effect.Effect<A, E>,
  decorate: (real: PartyServiceContract) => PartyServiceContract = (real) => real,
) =>
  withTemporaryDatabase(databaseUrl!, (client) =>
    Effect.gen(function* () {
      yield* runMigrations(client)
      const database = makePostgresDatabase(client)

      const [tenant] = yield* Effect.promise(
        () =>
          client<
            { id: string }[]
          >`insert into auth.tenants (slug) values ('onboarding') returning id`,
      )

      const tenantId = tenant!.id

      yield* Effect.gen(function* () {
        const authorization = yield* AuthorizationService

        const messaging = yield* makeMessagingService.pipe(
          Effect.provideService(Database, database),
        )

        const realParty = yield* makePartyService.pipe(
          Effect.provideService(Database, database),
          Effect.provideService(AuthorizationService, authorization),
          Effect.provideService(PartyEventPublisher, { append: messaging.append }),
        )

        const party = decorate(realParty)

        const catalog = StockKeepingLive.pipe(
          Layer.provideMerge(ProductLive),
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(Database, database),
              Layer.succeed(AuthorizationService, authorization),
              // Registering an item posts nothing.
              Layer.succeed(
                GeneralLedgerService,
                unusedService<GeneralLedgerServiceContract>("ledger"),
              ),
            ),
          ),
        )

        const onboarding = yield* makeOnboardingService.pipe(
          Effect.provideService(Database, database),
          Effect.provideService(AuthorizationService, authorization),
          Effect.provideService(PartyService, party),
          Effect.provideService(
            SalesDocumentService,
            unusedService<SalesDocumentServiceContract>("sales"),
          ),
          Effect.provideService(
            BillingOpeningService,
            unusedService<BillingOpeningServiceContract>("opening"),
          ),
          Effect.provideService(
            SettlementService,
            unusedService<SettlementServiceContract>("settlement"),
          ),
          Effect.provide(
            Layer.mergeAll(
              catalog,
              XlsxReaderLive,
              makePartyContactsTestLayer().pipe(
                Layer.provide(Layer.succeed(AuthorizationService, authorization)),
              ),
            ),
          ),
        )

        const products = yield* ProductService.pipe(Effect.provide(catalog))

        return yield* use({ client, tenantId, onboarding, party, products })
      }).pipe(
        Effect.provide(
          makeAuthorizationTestLayer(
            [
              ...Object.values(OnboardingCapabilities),
              PartyCapabilities.partyCreate,
              PartyCapabilities.partyRoleAssign,
              PartyCapabilities.partyRead,
              ProductCapabilities.productCreate,
              ProductCapabilities.productRead,
              InventoryCapabilities.itemCreate,
            ].map((capability) => ({
              userAccountId: principal.userAccountId,
              tenantId,
              capability,
            })),
          ),
        ),
      )
    }),
  )

it.effect.skipIf(databaseUrl === undefined)(
  "keeps rejected source ids out of staging and hides them on existing invalid rows",
  () =>
    withServices(({ client, tenantId, onboarding }) =>
      Effect.gen(function* () {
        const ref = { principal, tenantId, today: "2026-12-23" }
        const oversizedSourceId = "X".repeat(132_000)

        const staged = yield* onboarding.stage({
          ...ref,
          sourceInstance: "accurate-prod",
          objectKind: "party",
          mappingRevision: PartyMappingRevision,
          csv: csv(base[0]!, `${oversizedSourceId},person,Rejected Name,`),
        })

        const batchId = staged.summary.batch.id

        const stored = yield* Effect.promise(
          () =>
            client<{ source_id: string }[]>`
              select source_id from onboarding.import_rows
              where tenant_id = ${tenantId} and batch_id = ${batchId} order by row_number
            `,
        )

        assert.deepStrictEqual(
          stored.map((row) => row.source_id),
          ["C-1", ""],
        )

        // Simulate a rejected row staged by the previous parser.
        yield* Effect.promise(
          () => client`
            update onboarding.import_rows set source_id = ${oversizedSourceId}
            where tenant_id = ${tenantId} and batch_id = ${batchId} and status = 'invalid'
          `,
        )

        const rows = yield* onboarding.listRows({ ...ref, batchId })

        assert.deepStrictEqual(
          rows.map((row) => row.sourceId),
          ["C-1", ""],
        )
        assert.deepStrictEqual(
          rows[1]?.errors.map((error) => error.code),
          ["source_id_too_long"],
        )
      }),
    ),
)

it.effect.skipIf(databaseUrl === undefined)(
  "rolls back an interrupted record with its owner write and resumes without duplicates",
  () => {
    let roleAssignments = 0

    return withServices(
      ({ client, tenantId, onboarding, party }) =>
        Effect.gen(function* () {
          const ref = { principal, tenantId, today: "2026-12-23" }

          const stage = (...lines: ReadonlyArray<string>) =>
            onboarding.stage({
              ...ref,
              sourceInstance: "accurate-prod",
              objectKind: "party",
              mappingRevision: PartyMappingRevision,
              csv: csv(...lines),
            })

          const staged = yield* stage(...base)
          const batchId = staged.summary.batch.id

          yield* onboarding.rehearse({ ...ref, batchId })

          // The rehearsal committed no owner write, event, or identity.
          assert.deepStrictEqual(yield* counts(client, tenantId), {
            parties: 0,
            events: 0,
            identities: 0,
            applied: 0,
          })

          // The second record's role step fails after its Party insert and outbox event, inside the
          // record's transaction. Everything from that record must roll back together.
          const failure = yield* Effect.flip(onboarding.apply({ ...ref, batchId }))

          assert.instanceOf(failure, DatabaseFailure)
          assert.deepStrictEqual(yield* counts(client, tenantId), {
            parties: 1,
            events: 1,
            identities: 1,
            applied: 1,
          })

          const resumed = yield* onboarding.apply({ ...ref, batchId })

          assert.strictEqual(resumed.created, 2)
          assert.strictEqual(resumed.summary.batch.status, "applied")
          assert.deepStrictEqual(yield* counts(client, tenantId), {
            parties: 3,
            events: 3,
            identities: 3,
            applied: 3,
          })

          const again = yield* onboarding.apply({ ...ref, batchId })

          assert.strictEqual(again.created + again.linked, 0)

          const sameFile = yield* stage(...base)

          assert.isTrue(sameFile.alreadyStaged)
          assert.strictEqual(sameFile.summary.batch.id, batchId)

          // A different file that repeats C-1 to C-3 unchanged links them and creates only C-4.
          const next = yield* stage(...base, "C-4,person,Siti Aminah,")

          yield* onboarding.rehearse({ ...ref, batchId: next.summary.batch.id })

          const linked = yield* onboarding.apply({ ...ref, batchId: next.summary.batch.id })

          assert.deepStrictEqual([linked.created, linked.linked], [1, 3])
          assert.lengthOf(yield* party.list({ ...ref }), 4)
          assert.strictEqual((yield* counts(client, tenantId)).identities, 4)
        }),
      (real) => ({
        ...real,
        assignRole: (input) =>
          ++roleAssignments === 2
            ? Effect.fail(new DatabaseFailure({ operation: "party.assign_role", cause: "lost" }))
            : real.assignRole(input),
      }),
    )
  },
)

it.effect.skipIf(databaseUrl === undefined)(
  "the identity map's unique key stops two imports from creating the same record",
  () =>
    withServices(({ client, tenantId, onboarding }) =>
      Effect.gen(function* () {
        const ref = { principal, tenantId, today: "2026-12-23" }

        const prepare = (...lines: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const staged = yield* onboarding.stage({
              ...ref,
              sourceInstance: "accurate-prod",
              objectKind: "party",
              mappingRevision: PartyMappingRevision,
              csv: csv(...lines),
            })

            yield* onboarding.rehearse({ ...ref, batchId: staged.summary.batch.id })

            return staged.summary.batch.id
          })

        const first = yield* prepare(...base)
        const second = yield* prepare("C-0,person,Early Bird,", ...base)

        const results = yield* Effect.all(
          [
            onboarding.apply({ ...ref, batchId: first }),
            onboarding.apply({ ...ref, batchId: second }),
          ],
          { concurrency: 2 },
        )

        assert.strictEqual(results[0].created + results[1].created, 4)
        assert.strictEqual(results[0].linked + results[1].linked, 3)
        assert.deepStrictEqual(
          results.map((result) => result.summary.batch.status),
          ["applied", "applied"],
        )
        assert.deepStrictEqual(yield* counts(client, tenantId), {
          parties: 4,
          events: 4,
          identities: 4,
          applied: 7,
        })
      }),
    ),
)

it.effect.skipIf(databaseUrl === undefined)(
  "imports products once, registers stockable ones as stock items, and rolls a row back whole",
  () =>
    withServices(({ client, tenantId, onboarding, products }) =>
      Effect.gen(function* () {
        const ref = { principal, tenantId, today: "2026-12-23" }

        const prepare = (...lines: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const staged = yield* onboarding.stage({
              ...ref,
              sourceInstance: "accurate-prod",
              objectKind: "product",
              mappingRevision: ProductMappingRevision,
              csv: [
                "source_id,code,name,type,category,unit_of_measure,tracking,price",
                ...lines,
              ].join("\n"),
            })

            const batchId = staged.summary.batch.id
            yield* onboarding.rehearse({ ...ref, batchId })

            return batchId
          })

        const lines = [
          "P-1,paint-5l,Cat Tembok 5L,stockable,Cat,ltr,lot,99",
          "P-2,GLOVE,Sarung Tangan,consumable,,,,99",
          "P-3,INSTALL,Jasa Pasang,service,Jasa,hour,,99",
        ]

        const items = () =>
          Effect.promise(
            () => client<{ sku: string; unit: string; tracking: string; same_id: boolean }[]>`
              select i.sku, i.unit_of_measure as unit, i.tracking::text as tracking,
                exists (select 1 from product.products p where p.id = i.id) as same_id
              from inventory.items i where i.tenant_id = ${tenantId} order by i.sku
            `,
          )

        // Registering the stock item fails after the product insert: neither may remain.
        const first = yield* prepare(...lines)

        yield* Effect.promise(
          () => client`alter table inventory.items add constraint refuse_items check (false)`,
        )
        assert.instanceOf(
          yield* Effect.flip(onboarding.apply({ ...ref, batchId: first })),
          DatabaseFailure,
        )
        assert.deepStrictEqual(yield* products.listProducts(ref), [])
        yield* Effect.promise(
          () => client`alter table inventory.items drop constraint refuse_items`,
        )

        const applied = yield* onboarding.apply({ ...ref, batchId: first })

        assert.strictEqual(applied.created, 3)
        assert.deepStrictEqual(
          (yield* products.listProducts(ref)).map((product) => [
            product.code,
            product.type,
            product.category,
            product.unitOfMeasure,
          ]),
          [
            ["GLOVE", "consumable", null, "EA"],
            ["INSTALL", "service", "Jasa", "HOUR"],
            ["PAINT-5L", "stockable", "Cat", "LTR"],
          ],
        )
        assert.deepStrictEqual(
          (yield* items()).map((item) => ({ ...item })),
          [{ sku: "PAINT-5L", unit: "LTR", tracking: "lot", same_id: true }],
        )

        // The next export repeats them unchanged and adds one.
        const next = yield* prepare(...lines, "P-4,SCREW,Sekrup,stockable,,box,,1")
        const linked = yield* onboarding.apply({ ...ref, batchId: next })

        assert.deepStrictEqual([linked.created, linked.linked], [1, 3])

        // A Party of the same source id is a different record.
        const party = yield* onboarding.stage({
          ...ref,
          sourceInstance: "accurate-prod",
          objectKind: "party",
          mappingRevision: PartyMappingRevision,
          csv: csv("P-1,organization,PT Lain,"),
        })

        const batchId = party.summary.batch.id
        yield* onboarding.rehearse({ ...ref, batchId })
        assert.strictEqual((yield* onboarding.apply({ ...ref, batchId })).created, 1)
      }),
    ),
)
