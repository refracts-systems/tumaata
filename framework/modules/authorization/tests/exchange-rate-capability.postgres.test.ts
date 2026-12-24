import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { migrationSteps } from "../../../../tests/support/migration-steps.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

it.effect.skipIf(databaseUrl === undefined)(
  "keeps exchange rates readable for everyone who read them through the ledger",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { run, before, fromHere } = migrationSteps(client, "legal_entity_role_grants")
        yield* before
        yield* run(`
          insert into auth.tenants (id, slug)
          values ('018f3000-0000-7000-8000-000000000001', 'kurs');
          insert into identity.user_accounts (id, email)
          values ('018f3000-0000-7000-8000-000000000002', 'kurs@access.test');
          insert into "authorization".tenant_memberships (user_account_id, tenant_id)
          values ('018f3000-0000-7000-8000-000000000002', '018f3000-0000-7000-8000-000000000001');
          insert into "authorization".memberships (user_account_id, tenant_id, capability)
          select '018f3000-0000-7000-8000-000000000002', '018f3000-0000-7000-8000-000000000001', held
          from unnest(array['accounting.ledger.read', 'party.read']) as held;
          insert into "authorization".roles (id, tenant_id, name, description, created_by)
          values
            ('018f3000-0000-7000-8000-000000000003', '018f3000-0000-7000-8000-000000000001',
              'reader', '', 'admin'),
            ('018f3000-0000-7000-8000-000000000004', '018f3000-0000-7000-8000-000000000001',
              'Former', '', 'admin');
          insert into "authorization".role_capabilities
            (tenant_id, role_id, capability, added_by, removed_at, removed_by)
          values
            ('018f3000-0000-7000-8000-000000000001', '018f3000-0000-7000-8000-000000000003',
              'accounting.ledger.read', 'admin', null, null),
            ('018f3000-0000-7000-8000-000000000001', '018f3000-0000-7000-8000-000000000004',
              'accounting.ledger.read', 'admin', now(), 'admin')`)
        yield* fromHere

        const rows = yield* Effect.promise(
          async () =>
            await client`
              select 'member' as holder, capability from "authorization".memberships
              union all
              select role.name, held.capability from "authorization".role_capabilities held
              join "authorization".roles role on role.id = held.role_id
              where held.removed_at is null
              order by holder, capability`,
        )

        assert.deepStrictEqual(
          rows.map((row) => [row["holder"], row["capability"]]),
          [
            ["member", "accounting.exchange_rate.read"],
            ["member", "accounting.ledger.read"],
            ["member", "party.read"],
            ["reader", "accounting.exchange_rate.read"],
            ["reader", "accounting.ledger.read"],
          ],
        )
      }),
    ),
)
