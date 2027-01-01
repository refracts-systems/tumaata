import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"

import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import type { Sql } from "postgres"

import { MigrationFailure, readMigrationState } from "../../../framework/platform/mod.ts"
import { extensionChains, runAllMigrations } from "./extensions.ts"

/**
 * An upgrade is tried on a copy of the data first (ADR-0308). The report says from which migrations to
 * which the copy went and whether the books, the stock, and the records came through. The migrator can
 * ask for it before it touches the real database.
 */
export const RehearsalReport = Schema.Struct({
  formatVersion: Schema.Literal(1),
  /** What the database had applied, and what the build brings; both have to be the same for real. */
  from: Schema.String,
  to: Schema.String,
  migrations: Schema.Array(Schema.String),
  rehearsedAt: Schema.String,
  /** How long the real upgrade will take at least, on a machine like this one. */
  seconds: Schema.Number,
  problems: Schema.Array(Schema.String),
})

export type RehearsalReport = typeof RehearsalReport.Type

export class RehearsalRequired extends Schema.TaggedError<RehearsalRequired>()(
  "RehearsalRequired",
  { reason: Schema.String },
) {}

const digest = (lines: ReadonlyArray<string>) =>
  createHash("sha256").update(lines.join("\n")).digest("hex")

const migrationState = (client: Sql) =>
  Effect.gen(function* () {
    const states = [
      yield* readMigrationState(client),
      ...(yield* Effect.forEach(yield* extensionChains, ({ directory, journal }) =>
        readMigrationState(client, directory, journal),
      )),
    ]

    return {
      from: digest(states.flatMap(({ applied }) => applied)),
      to: digest(states.flatMap(({ available }) => available)),
      pending: states.flatMap(({ pending }) => pending),
    }
  })

const ask = <A>(question: () => Promise<A>) =>
  Effect.tryPromise({
    try: question,
    catch: (cause) => new MigrationFailure({ filename: "rehearsal", cause }),
  })

/** Figures that no upgrade may change, each with the table that it is read from. */
const figures = [
  {
    name: "the balance of an account",
    table: "accounting.journal_lines",
    read: `select tenant_id || ' ' || account_id as key, sum(debit)::text || ' ' || sum(credit)::text as value
      from accounting.journal_lines group by tenant_id, account_id`,
  },
  {
    name: "the stock of an item in a warehouse",
    table: "inventory.stock_balances",
    read: `select tenant_id || ' ' || warehouse_id || ' ' || item_id as key,
      on_hand::text || ' ' || reserved::text as value from inventory.stock_balances`,
  },
  {
    name: "what is open on an invoice",
    table: "billing.invoices",
    read: `select tenant_id || ' ' || id as key, open_amount::text as value from billing.invoices`,
  },
] as const

const systemSchemas = ["pg_catalog", "information_schema", "system", "pgque"]

type Row = { readonly key: string; readonly value: string }

const countRows = async (client: Sql) => {
  const tables = await client<{ schema: string; name: string }[]>`
    select table_schema as schema, table_name as name from information_schema.tables
    where table_type = 'BASE TABLE' and table_schema <> all(${systemSchemas})
    order by 1, 2
  `

  const counts = new Map<string, number>()

  for (const { schema, name } of tables) {
    const [row] = await client<{ rows: string }[]>`
      select count(*)::text as rows from ${client(schema)}.${client(name)}
    `

    counts.set(`${schema}.${name}`, Number(row?.rows ?? 0))
  }

  return counts
}

const takeStock = async (client: Sql) => {
  const counts = await countRows(client)
  const values = new Map<string, ReadonlyMap<string, string>>()

  for (const { name, table, read } of figures) {
    const rows = counts.has(table) ? await client.unsafe<Row[]>(read) : []
    values.set(name, new Map(rows.map(({ key, value }) => [key, value])))
  }

  return { counts, values }
}

type Stock = Awaited<ReturnType<typeof takeStock>>

/** What an upgrade lost or changed. Tables may gain rows, and a renamed table shows up for a person to judge. */
export const compareStock = (before: Stock, after: Stock): ReadonlyArray<string> => [
  ...[...before.counts].flatMap(([table, rows]) => {
    const now = after.counts.get(table)

    if (now === undefined) return rows === 0 ? [] : [`${table} had ${rows} rows and is gone`]

    return now < rows ? [`${table} went from ${rows} to ${now} rows`] : []
  }),
  ...[...before.values].flatMap(([name, rows]) => {
    const changed = [...rows].filter(([key, value]) => after.values.get(name)?.get(key) !== value)

    return changed.length === 0 ? [] : [`${name} changed ${changed.length} times`]
  }),
]

/** Upgrades the copy behind this connection and says how it went. Never give it the real database. */
export const rehearseUpgrade = Effect.fnUntraced(function* (client: Sql) {
  const { from, to, pending } = yield* migrationState(client)
  const before = yield* ask(() => takeStock(client))
  const started = yield* Clock.currentTimeMillis
  yield* runAllMigrations(client)
  const ended = yield* Clock.currentTimeMillis
  const after = yield* ask(() => takeStock(client))

  return {
    formatVersion: 1,
    from,
    to,
    migrations: pending,
    rehearsedAt: new Date(ended).toISOString(),
    seconds: Math.round((ended - started) / 1000),
    problems: compareStock(before, after),
  } satisfies RehearsalReport
})

const hasCompanies = async (client: Sql) => {
  const [table] = await client<{ found: boolean }[]>`
    select to_regclass('auth.tenants') is not null as found
  `

  if (table?.found !== true) return false

  const [row] = await client<
    { found: boolean }[]
  >`select exists (select 1 from auth.tenants) as found`

  return row?.found === true
}

/** A rehearsal older than this says too little about the data of today. */
const maxAgeDays = 14

const readReport = (path: string) =>
  ask(() => readFile(path, "utf8")).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(RehearsalReport))),
    Effect.mapError(
      () => new RehearsalRequired({ reason: `${path} is not a report of a rehearsal` }),
    ),
  )

/** Lets an upgrade of a database with companies through only with a good rehearsal of this same upgrade. */
export const requireRehearsal = Effect.fnUntraced(function* (client: Sql, path: string) {
  const { from, to, pending } = yield* migrationState(client)

  if (pending.length === 0 || !(yield* ask(() => hasCompanies(client)))) return

  const refuse = (reason: string) => Effect.fail(new RehearsalRequired({ reason }))

  if (path === "") {
    return yield* refuse(
      `this upgrade has ${pending.length} migrations; rehearse it on a copy and give the report in TUMAATA_REHEARSAL_REPORT`,
    )
  }

  const report = yield* readReport(path)
  const age = (yield* Clock.currentTimeMillis) - Date.parse(report.rehearsedAt)

  if (report.from !== from || report.to !== to) {
    return yield* refuse("the rehearsal was of another version, before or after")
  }

  if (report.problems.length > 0) {
    return yield* refuse(`the rehearsal found problems: ${report.problems.join("; ")}`)
  }

  if (!(age < maxAgeDays * 86_400_000)) {
    return yield* refuse(`the rehearsal is more than ${maxAgeDays} days old`)
  }
})
