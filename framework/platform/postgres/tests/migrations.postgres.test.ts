import { assert, it } from "@effect/vitest"
import { readMigrationFiles } from "drizzle-orm/migrator"
import * as Effect from "effect/Effect"

import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { postgresCode } from "../../../../tests/support/postgres-error.ts"
import { runMigrations } from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]

it.effect.skipIf(databaseUrl === undefined)(
  "applies the complete migration catalog to a clean database",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        yield* runMigrations(client)

        const applied = yield* Effect.promise(
          () =>
            client<{ name: string; hash: string }[]>`
            select name, hash
            from system.schema_migrations
            order by id
          `,
        )

        const local = readMigrationFiles({ migrationsFolder: "db/migrations" })

        const partyTable = yield* Effect.promise(
          () =>
            client<{ table_name: string }[]>`
            select table_name
            from information_schema.tables
            where table_schema = 'party' and table_name = 'party_identifiers'
          `,
        )

        assert.deepStrictEqual(
          applied.map(({ name, hash }) => ({ name, hash })),
          local.map(({ name, hash }) => ({ name, hash })),
        )
        assert.strictEqual(partyTable[0]?.table_name, "party_identifiers")
      }),
    ),
)

// A row trigger does not fire for TRUNCATE, so a table that refuses DELETE needs both.
it.effect.skipIf(databaseUrl === undefined)(
  "refuses to truncate every table whose rows a trigger protects from deletion",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)

        // tgtype bits: 2 is BEFORE, 8 is DELETE, 32 is TRUNCATE. PgQue rotates its own tables.
        const tables = yield* Effect.promise(
          () =>
            client<{ name: string; guarded: boolean }[]>`
            select format('%I.%I', n.nspname, c.relname) as name,
              bool_or(t.tgtype & 32 > 0) as guarded
            from pg_trigger t
            join pg_class c on c.oid = t.tgrelid
            join pg_namespace n on n.oid = c.relnamespace
            where not t.tgisinternal and n.nspname <> 'pgque'
            group by 1
            having bool_or(t.tgtype & 2 > 0 and t.tgtype & 8 > 0)
            order by 1
          `,
        )

        assert.include(
          tables.map((table) => table.name),
          "accounting.journal_entries",
        )
        assert.deepStrictEqual(
          tables.filter((table) => !table.guarded).map((table) => table.name),
          [],
        )

        for (const { name } of tables) {
          const refused = yield* Effect.tryPromise({
            try: () => client.unsafe(`truncate ${name} cascade`),
            catch: (cause) => cause,
          }).pipe(Effect.flip)

          assert.include(["55000", "23514"], postgresCode(refused), name)
        }

        // Truncating a parent reaches the protected tables too.
        const cascaded = yield* Effect.tryPromise({
          try: () => client`truncate auth.tenants cascade`,
          catch: (cause) => cause,
        }).pipe(Effect.flip)

        assert.include(["55000", "23514"], postgresCode(cascaded))
      }),
    ),
)
