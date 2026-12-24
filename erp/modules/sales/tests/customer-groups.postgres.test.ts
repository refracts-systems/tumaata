import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { Database, uuidv7 } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationDenied,
  AuthorizationService,
} from "../../../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../../../../tests/support/access-fixture.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import {
  CustomerGroupAlreadyExists,
  CustomerGroupNotFound,
  CustomerGroupService,
  CustomerGroupsLive,
  CustomerNotFound,
  SalesCapabilities,
} from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]

it.effect.skipIf(databaseUrl === undefined)(
  "keeps a customer in at most one group [SAL-GROUP-1]",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { database, authorization, tenantId, people, allow, as } = yield* accessFixture(
          client,
          ["seller", "reader"],
        )

        yield* allow(people.seller, [SalesCapabilities.customerRead])
        yield* allow(people.seller, [SalesCapabilities.customerGroupConfigure])
        yield* allow(people.reader, [SalesCapabilities.customerRead])
        const customerId = uuidv7()

        yield* Effect.promise(
          () =>
            client`insert into sales.customers (id, tenant_id, name, email)
              values (${customerId}, ${tenantId}, 'PT Pembeli', 'finance@pembeli.test')`,
        )

        yield* Effect.gen(function* () {
          const groups = yield* CustomerGroupService
          const seller = as(people.seller)
          const reader = as(people.reader)
          const retail = yield* groups.createGroup({ ...seller, name: "Ritel" })
          const government = yield* groups.createGroup({ ...seller, name: "Pemerintah" })

          assert.instanceOf(
            yield* Effect.flip(groups.createGroup({ ...seller, name: "RITEL" })),
            CustomerGroupAlreadyExists,
          )
          assert.instanceOf(
            yield* Effect.flip(
              groups.renameGroup({ ...seller, customerGroupId: retail.id, name: "pemerintah" }),
            ),
            CustomerGroupAlreadyExists,
          )
          yield* groups.renameGroup({ ...seller, customerGroupId: retail.id, name: "Toko" })

          const assign = (customerGroupId: string | null, customer = customerId) =>
            groups.assignGroup({ ...seller, customerId: customer, customerGroupId })

          yield* assign(government.id)
          yield* assign(retail.id)
          assert.deepStrictEqual(yield* groups.getGroupOfCustomer({ ...reader, customerId }), {
            customerId,
            customerGroupId: retail.id,
          })
          assert.deepStrictEqual(
            (yield* groups.listGroups(reader)).map((group) => [group.name, group.customerCount]),
            [
              ["Pemerintah", 0],
              ["Toko", 1],
            ],
          )

          assert.instanceOf(yield* Effect.flip(assign(uuidv7())), CustomerGroupNotFound)
          assert.instanceOf(yield* Effect.flip(assign(null, uuidv7())), CustomerNotFound)
          assert.isNull((yield* assign(null)).customerGroupId)

          assert.instanceOf(
            yield* Effect.flip(groups.createGroup({ ...reader, name: "Lain" })),
            AuthorizationDenied,
          )
          assert.instanceOf(
            yield* Effect.flip(
              groups.assignGroup({ ...reader, customerId, customerGroupId: retail.id }),
            ),
            AuthorizationDenied,
          )
        }).pipe(
          Effect.provide(
            CustomerGroupsLive.pipe(
              Layer.provide(Layer.succeed(Database, database)),
              Layer.provide(Layer.succeed(AuthorizationService, authorization)),
            ),
          ),
        )
      }),
    ),
)
