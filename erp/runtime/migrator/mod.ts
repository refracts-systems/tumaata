import "../../../tooling/load-env.ts"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import postgres, { type Sql } from "postgres"

import { runAllMigrations } from "./extensions.ts"
import { requireRehearsal } from "./rehearsal.ts"
import { isMain, requiredDatabaseUrl } from "../../../tooling/entrypoint.ts"

/** `rehearsed` asks for the report of a rehearsal before an upgrade of a database with companies. */
const beforeUpgrade = (client: Sql) =>
  process.env["TUMAATA_UPGRADE_POLICY"] === "rehearsed"
    ? requireRehearsal(client, process.env["TUMAATA_REHEARSAL_REPORT"] ?? "")
    : Effect.void

export const migrate = (url: string) => {
  const client = postgres(url)

  return Effect.acquireUseRelease(
    Effect.succeed(client),
    (connection) => beforeUpgrade(connection).pipe(Effect.andThen(runAllMigrations(connection))),
    (connection) => Effect.promise(() => connection.end()),
  )
}

if (isMain(import.meta.url)) {
  const url = requiredDatabaseUrl()

  const result = await Effect.runPromiseExit(migrate(url))

  if (Exit.isFailure(result)) {
    console.error(Cause.pretty(result.cause))
    process.exit(1)
  }

  console.log("Database migrations are up to date")
}
