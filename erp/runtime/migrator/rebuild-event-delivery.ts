import "../../../tooling/load-env.ts"
import { readFile } from "node:fs/promises"
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as Effect from "effect/Effect"
import postgres, { type Sql } from "postgres"

import { DatabaseFailure } from "../../../framework/foundation/mod.ts"
import { isMain, requiredDatabaseUrl } from "../../../tooling/entrypoint.ts"

/** The migrations that install PgQue, in order. An upgrade adds its own. */
const installers = ["db/migrations/20261223114221_install_pgque/migration.sql"]

/**
 * Replaces PgQue's state with an empty installation (ADR-0182). The outbox and the receipts stay,
 * so the event worker sends every event without a receipt again when it next starts.
 */
export const rebuildEventDelivery = (client: Sql) =>
  Effect.tryPromise({
    try: async () => {
      const scripts = await Promise.all(installers.map((path) => readFile(path, "utf8")))

      await client.begin(async (transaction) => {
        await transaction.unsafe("drop schema if exists pgque cascade")

        for (const script of scripts) await transaction.unsafe(script)
      })
    },
    catch: (cause) => new DatabaseFailure({ operation: "event-delivery-rebuild", cause }),
  })

if (isMain(import.meta.url)) {
  const url = requiredDatabaseUrl()

  Effect.scoped(
    Effect.gen(function* () {
      const client = postgres(url, { max: 1, onnotice: () => undefined })
      yield* Effect.addFinalizer(() => Effect.promise(() => client.end()))
      yield* rebuildEventDelivery(client)
      yield* Effect.logInfo("PgQue rebuilt; start the event worker to send waiting events again")
    }),
  ).pipe(NodeRuntime.runMain)
}
