import * as Effect from "effect/Effect"
import postgres, { type Sql } from "postgres"

import { uuidv7 } from "../../framework/foundation/mod.ts"

/**
 * Roles belong to the server, so migrations that install PgQue at the same time on a new server
 * would both create them. Tests create them first, one at a time (ADR-0182).
 */
const createPgqueRoles = (admin: Sql) =>
  admin.begin(async (transaction) => {
    await transaction`select pg_advisory_xact_lock(hashtextextended('tumaata_test_pgque_roles', 0))`

    const [found] = await transaction`select 1 from pg_roles where rolname = 'pgque_admin'`

    if (found !== undefined) return

    await transaction.unsafe(`
      create role pgque_reader;
      create role pgque_writer;
      create role pgque_admin in role pgque_reader, pgque_writer;
    `)
  })

export const withTemporaryDatabase = <A, E, R>(
  databaseUrl: string,
  use: (client: Sql, databaseUrl: string) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | unknown, R> => {
  const databaseName = `tumaata_test_${uuidv7().replaceAll("-", "")}`
  const targetUrl = new URL(databaseUrl)
  targetUrl.pathname = `/${databaseName}`

  return Effect.acquireUseRelease(
    Effect.sync(() => postgres(databaseUrl, { max: 1 })),
    (admin) =>
      Effect.acquireUseRelease(
        Effect.promise(async () => {
          await createPgqueRoles(admin)
          await admin.unsafe(`create database "${databaseName}"`)

          return postgres(targetUrl.toString(), { max: 4 })
        }),
        (client) => use(client, targetUrl.toString()),
        (client) => Effect.promise(() => client.end()),
      ).pipe(
        Effect.ensuring(
          Effect.promise(() =>
            admin.unsafe(`drop database if exists "${databaseName}" with (force)`),
          ),
        ),
      ),
    (admin) => Effect.promise(() => admin.end()),
  )
}
