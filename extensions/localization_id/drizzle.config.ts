import "../../tooling/load-env.ts"
import { defineConfig } from "drizzle-kit"
import process from "node:process"

const databaseUrl = process.env.DATABASE_URL

if (!databaseUrl) {
  throw new Error("Missing DATABASE_URL in Varlock schema or .env.local")
}

// The extension's own migration chain and journal (ADR-0136); the core chain never sees it.
export default defineConfig({
  schema: "./extensions/localization_id/db/schema.ts",
  out: "./extensions/localization_id/db/migrations",
  dialect: "postgresql",
  dbCredentials: { url: databaseUrl },
  migrations: { schema: "system", table: "extension_migrations_localization_id" },
  schemaFilter: ["localization_id"],
  breakpoints: true,
  strict: true,
  verbose: true,
})
