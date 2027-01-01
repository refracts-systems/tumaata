import "../../../tooling/load-env.ts"
import { writeFile } from "node:fs/promises"

import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import postgres from "postgres"

import { isMain } from "../../../tooling/entrypoint.ts"
import { rehearseUpgrade } from "./rehearsal.ts"

// Upgrades a copy of the data and writes what it found (ADR-0308). docs/operations/upgrading.md has the steps.
if (isMain(import.meta.url)) {
  const url = process.env["TUMAATA_DISPOSABLE_DATABASE_URL"] || undefined
  const path = process.env["TUMAATA_REHEARSAL_REPORT"] || "rehearsal.json"

  if (url === undefined) {
    console.error("TUMAATA_DISPOSABLE_DATABASE_URL is required: the address of a copy of the data")
    process.exit(1)
  }

  const name = decodeURIComponent(new URL(url).pathname.slice(1))

  if (process.env["TUMAATA_CONFIRM_DISPOSABLE_DATABASE"] !== name) {
    console.error(`${name} will be changed. Repeat its name in TUMAATA_CONFIRM_DISPOSABLE_DATABASE`)
    process.exit(1)
  }

  const client = postgres(url, { onnotice: () => undefined })
  const result = await Effect.runPromiseExit(rehearseUpgrade(client))
  await client.end()

  if (Exit.isFailure(result)) {
    console.error(Cause.pretty(result.cause))
    process.exit(1)
  }

  const report = result.value
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`, "utf8")

  for (const problem of report.problems) console.error(`problem: ${problem}`)

  console.log(
    `migrations: ${report.migrations.length}, seconds: ${report.seconds}, ` +
      `problems: ${report.problems.length}; the report is in ${path}`,
  )

  if (report.problems.length > 0) process.exit(1)
}
