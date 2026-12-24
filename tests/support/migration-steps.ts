import { readMigrationFiles } from "drizzle-orm/migrator"
import * as Effect from "effect/Effect"
import type { Sql } from "postgres"

/** Runs the migrations before one named migration, then the rest, to test what it does to data. */
export const migrationSteps = (client: Sql, name: string) => {
  const migrations = readMigrationFiles({ migrationsFolder: "db/migrations" })
  const at = migrations.findIndex((migration) => migration.name.endsWith(`_${name}`))
  const run = (statement: string) => Effect.promise(async () => await client.unsafe(statement))

  const apply = (part: typeof migrations) =>
    Effect.asVoid(run(part.flatMap(({ sql }) => sql).join(";\n")))

  return { run, before: apply(migrations.slice(0, at)), fromHere: apply(migrations.slice(at)) }
}
