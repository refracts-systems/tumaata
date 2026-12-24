import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { migrationSteps } from "../support/migration-steps.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { postgresConstraint } from "../support/postgres-error.ts"

const databaseUrl = process.env["DATABASE_URL"]
const id = (suffix: number) => `018f5000-0000-7000-8000-${String(suffix).padStart(12, "0")}`

const [tenant, organization, partner, entity] = [id(1), id(2), id(3), id(4)]

// ADR-0187 decision 7. [SAL-READ-1] [PRC-READ-2]
it.effect.skipIf(databaseUrl === undefined)(
  "gives drafts and supplier accounts their legal entity, and leaves confirmed orders as they are",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { run, before, fromHere } = migrationSteps(client, "supplier_account_legal_entity")
        yield* before
        yield* run(`
          insert into auth.tenants (id, slug) values ('${tenant}', 'draf');
          insert into party.parties (id, tenant_id, kind, name)
          values ('${organization}', '${tenant}', 'organization', 'PT Sini'),
            ('${partner}', '${tenant}', 'organization', 'PT Mitra');
          insert into party.legal_entities (id, tenant_id, organization_party_id)
          values ('${entity}', '${tenant}', '${organization}');
          insert into party.party_roles (tenant_id, party_id, role)
          values ('${tenant}', '${partner}', 'customer'), ('${tenant}', '${partner}', 'supplier');
          insert into party.party_relationships (id, tenant_id, party_id, legal_entity_id, kind)
          values ('${id(5)}', '${tenant}', '${partner}', '${entity}', 'customer'),
            ('${id(6)}', '${tenant}', '${partner}', '${entity}', 'supplier');
          insert into procurement.supplier_accounts (tenant_id, supplier_relationship_id)
          values ('${tenant}', '${id(6)}');
          insert into sales.customers
            (id, tenant_id, name, email, party_id, party_relationship_id, legal_entity_id)
          values
            ('${id(7)}', '${tenant}', 'Mitra', 'm@a.test', '${partner}', '${id(5)}', '${entity}'),
            ('${id(8)}', '${tenant}', 'Lama', 'l@a.test', null, null, null);
          insert into sales.quotations (id, tenant_id, customer_id, total)
          values ('${id(10)}', '${tenant}', '${id(7)}', 5), ('${id(11)}', '${tenant}', '${id(8)}', 5);
          insert into sales.orders (id, tenant_id, customer_id, total)
          values ('${id(12)}', '${tenant}', '${id(7)}', 5), ('${id(13)}', '${tenant}', '${id(8)}', 5),
            ('${id(14)}', '${tenant}', '${id(7)}', 5);
          insert into sales.order_lines (tenant_id, order_id, item_id, quantity, unit_price)
          select '${tenant}', id, '${id(9)}', 1, 5 from sales.orders;
          update sales.orders
          set status = 'confirmed', confirmation_idempotency_key = 'old', confirmed_at = now()
          where id = '${id(14)}'`)
        yield* fromHere

        const entities = (table: string) =>
          Effect.promise(async () =>
            (
              await client.unsafe<{ legal_entity_id: string | null }[]>(
                `select legal_entity_id from ${table} order by id`,
              )
            ).map((row) => row.legal_entity_id),
          )

        assert.deepStrictEqual(yield* entities("procurement.supplier_accounts"), [entity])
        assert.deepStrictEqual(yield* entities("sales.quotations"), [entity, null])
        assert.deepStrictEqual(yield* entities("sales.orders"), [entity, null, null])

        // A confirmed order can be cancelled, but its legal entity does not change with it.
        const refused = yield* Effect.tryPromise({
          try: async () =>
            await client.unsafe(`
              update sales.orders set status = 'cancelled', legal_entity_id = '${entity}'
              where id = '${id(14)}'`),
          catch: (cause) => cause,
        }).pipe(Effect.flip, Effect.map(postgresConstraint))

        assert.strictEqual(refused, "sales_terminal_order_immutable")
        yield* run(`update sales.orders set status = 'cancelled' where id = '${id(14)}'`)
      }),
    ),
  { timeout: 120_000 },
)
