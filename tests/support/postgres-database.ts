import { createHash } from "node:crypto"

import { readMigrationFiles } from "drizzle-orm/migrator"
import * as Effect from "effect/Effect"
import postgres, { type Sql } from "postgres"

import { uuidv7 } from "../../framework/foundation/mod.ts"
import { makePostgresDatabase, runMigrations } from "../../framework/platform/mod.ts"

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

const templatePrefix = "tumaata_template_"

/**
 * One database with the core migrations for each state of `db/migrations`. A test copies it in a tenth
 * of the time that the migrations take. The first test that needs it makes it, while the others wait.
 */
const makeTemplate = async (admin: Sql, databaseUrl: string) => {
  const migrations = readMigrationFiles({ migrationsFolder: "db/migrations" })
  const state = createHash("sha256").update(migrations.map(({ hash }) => hash).join("\n"))
  const name = `${templatePrefix}${state.digest("hex").slice(0, 16)}`
  const unfinished = `${name}_unfinished`

  await admin`select pg_advisory_lock(hashtextextended('tumaata_test_template', 0))`

  try {
    const [found] = await admin`select 1 from pg_database where datname = ${name}`

    if (found !== undefined) return name

    // Templates of other migrations are left by other branches; a day later nobody is copying them.
    const old = await admin<{ datname: string }[]>`
      select datname from pg_database
      where starts_with(datname, ${templatePrefix})
        and (pg_stat_file('base/' || oid || '/PG_VERSION')).modification < now() - interval '1 day'
    `

    for (const { datname } of [...old, { datname: unfinished }]) {
      await admin.unsafe(`drop database if exists "${datname}" with (force)`)
    }

    await admin.unsafe(`create database "${unfinished}"`)
    const url = new URL(databaseUrl)
    url.pathname = `/${unfinished}`
    const client = postgres(url.toString(), { max: 1 })

    try {
      await Effect.runPromise(runMigrations(client))
    } finally {
      await client.end()
    }

    await admin.unsafe(`alter database "${unfinished}" rename to "${name}"`)

    return name
  } finally {
    await admin`select pg_advisory_unlock(hashtextextended('tumaata_test_template', 0))`
  }
}

let template: Promise<string> | undefined

const withDatabase = <A, E, R>(
  databaseUrl: string,
  from: (admin: Sql) => Promise<string>,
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
          await admin.unsafe(`create database "${databaseName}" template "${await from(admin)}"`)

          const client = postgres(targetUrl.toString(), { max: 4 })
          // Drizzle changes how the client writes JSON, also for a test that uses only the client.
          makePostgresDatabase(client)

          return client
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

/** A database of its own for one test, with the core migrations applied. */
export const withTemporaryDatabase = <A, E, R>(
  databaseUrl: string,
  use: (client: Sql, databaseUrl: string) => Effect.Effect<A, E, R>,
) =>
  withDatabase(
    databaseUrl,
    (admin) => (template ??= makeTemplate(admin, databaseUrl)),
    (client, url) =>
      // PgQue waits longer for its first event when its queue looks old, and the copy has the age of the template.
      Effect.promise(async () => await client`update pgque.tick set tick_time = now()`).pipe(
        Effect.andThen(use(client, url)),
      ),
  )

/** A database without tables, for a test of the migrations themselves. */
export const withEmptyDatabase = <A, E, R>(
  databaseUrl: string,
  use: (client: Sql, databaseUrl: string) => Effect.Effect<A, E, R>,
) => withDatabase(databaseUrl, async () => "template1", use)
