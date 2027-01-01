import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import type { Sql } from "postgres"

import { seedErpFixture } from "../../../tests/support/erp-fixture.ts"
import { withTemporaryDatabase } from "../../../tests/support/postgres-database.ts"
import { runAllMigrations } from "./extensions.ts"
import {
  compareStock,
  type RehearsalReport,
  rehearseUpgrade,
  requireRehearsal,
} from "./rehearsal.ts"

const databaseUrl = process.env["DATABASE_URL"]

/** As if the version in use did not have the governance extension yet. */
const withoutGovernance = (client: Sql) =>
  Effect.promise(async () => {
    await client`drop schema governance cascade`
    await client`drop table system.extension_migrations_governance`
  })

const reasonOf = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, {
    onSuccess: () => "",
    onFailure: (error) =>
      "message" in error ? `${error._tag}: ${String(error.message)}` : error._tag,
  })

const reportFile = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "rehearsal-"))),
  (folder) => Effect.promise(() => rm(folder, { recursive: true })),
).pipe(Effect.map((folder) => join(folder, "rehearsal.json")))

// ADR-0308
it.effect.skipIf(databaseUrl === undefined)(
  "lets an upgrade through only after a good rehearsal of the same upgrade",
  () =>
    Effect.scoped(
      withTemporaryDatabase(databaseUrl!, (client) =>
        Effect.gen(function* () {
          const path = yield* reportFile

          const keep = (report: RehearsalReport) =>
            Effect.promise(() => writeFile(path, JSON.stringify(report)))

          // A new installation has nothing to lose.
          yield* requireRehearsal(client, "")
          yield* runAllMigrations(client)
          yield* seedErpFixture(client)
          yield* requireRehearsal(client, "")

          yield* withoutGovernance(client)
          assert.match(yield* reasonOf(requireRehearsal(client, "")), /RehearsalRequired: .*copy/)
          assert.match(yield* reasonOf(requireRehearsal(client, path)), /not a report/)

          const report = yield* rehearseUpgrade(client)
          assert.deepStrictEqual(report.problems, [])
          assert.isNotEmpty(report.migrations)
          yield* keep(report)

          // The copy went through; now the same for the real one.
          yield* withoutGovernance(client)
          const real = new Date(report.rehearsedAt).getTime()
          const at = (days: number) => new Date(real - days * 86_400_000).toISOString()
          yield* keep({ ...report, rehearsedAt: new Date().toISOString() })
          yield* requireRehearsal(client, path)

          yield* keep({ ...report, from: report.to })
          assert.match(yield* reasonOf(requireRehearsal(client, path)), /another version/)
          yield* keep({ ...report, problems: ["sales.orders went from 3 to 2 rows"] })
          assert.match(yield* reasonOf(requireRehearsal(client, path)), /3 to 2 rows/)
          yield* keep({ ...report, rehearsedAt: at(15) })
          assert.match(yield* reasonOf(requireRehearsal(client, path)), /14 days/)
        }),
      ),
    ),
)

it("names what an upgrade lost or changed", () => {
  const stock = (rows: number, balance: string) => ({
    counts: new Map([["sales.orders", rows]]),
    values: new Map([["the balance of an account", new Map([["a", balance]])]]),
  })

  assert.deepStrictEqual(compareStock(stock(3, "10.00 0.00"), stock(4, "10.00 0.00")), [])
  assert.deepStrictEqual(compareStock(stock(3, "10.00 0.00"), stock(2, "9.00 0.00")), [
    "sales.orders went from 3 to 2 rows",
    "the balance of an account changed 1 times",
  ])
  assert.deepStrictEqual(
    compareStock(stock(3, "10.00 0.00"), { counts: new Map(), values: new Map() }),
    ["sales.orders had 3 rows and is gone", "the balance of an account changed 1 times"],
  )
})
