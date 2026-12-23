import { assert, it } from "@effect/vitest"
import { readMigrationFiles } from "drizzle-orm/migrator"
import * as Effect from "effect/Effect"

import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

// ADR-0175: layouts saved before they had names become the versions of the default layout.
it.effect.skipIf(databaseUrl === undefined)(
  "keeps the saved versions as the default layout's and protects them again",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const migrations = readMigrationFiles({ migrationsFolder: "db/migrations" })
        const named = migrations.findIndex(({ name }) => name.endsWith("_named_print_layouts"))

        const run = (statement: string) =>
          Effect.promise(async () => await client.unsafe(statement))

        const apply = (part: typeof migrations) => run(part.flatMap(({ sql }) => sql).join(";\n"))

        yield* apply(migrations.slice(0, named))

        yield* run(`
          insert into auth.tenants (id, slug)
          values ('018f3000-0000-7000-8000-000000000001', 'cetak');
          insert into print_layouts.print_layout_versions
            (tenant_id, legal_entity_id, document_type, version, settings, created_by)
          select '018f3000-0000-7000-8000-000000000001', legal_entity::uuid,
            'billing.customer_invoice', version, '{}', 'admin'
          from (values
            ('018f3000-0000-7000-8000-000000000002', 1),
            ('018f3000-0000-7000-8000-000000000002', 2),
            ('018f3000-0000-7000-8000-000000000003', 1)
          ) as saved (legal_entity, version)`)

        yield* apply(migrations.slice(named))

        const rows = yield* Effect.promise(
          async () =>
            await client`
            select layout.rule_kind, count(*)::int as versions
            from print_layouts.print_layouts layout
            join print_layouts.print_layout_versions version on version.layout_id = layout.id
              and version.legal_entity_id = layout.legal_entity_id
            group by layout.id, layout.rule_kind order by versions`,
        )

        assert.deepStrictEqual(
          rows.map((row) => [row["rule_kind"], row["versions"]]),
          [
            ["default", 1],
            ["default", 2],
          ],
        )

        const failure = yield* Effect.tryPromise({
          try: () => client`update print_layouts.print_layout_versions set version = 9`,
          catch: String,
        }).pipe(Effect.flip)

        assert.match(failure, /cannot be changed or removed/)
      }),
    ),
)
