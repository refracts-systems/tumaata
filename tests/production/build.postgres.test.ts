import { type ChildProcess, execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync } from "node:fs"
import { createServer } from "node:net"
import { resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"

import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { ErpModules } from "../../erp/runtime/modules.gen.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

/**
 * The checks of a built release, run on the folder that `pnpm run production:artifacts` makes or that
 * its archive unpacks to. Put the folder outside the repository, so that nothing is found by luck.
 */
const build = process.env["TUMAATA_TEST_BUILD"]
const databaseUrl = process.env["DATABASE_URL"]
const notGiven = build === undefined || build === "" || databaseUrl === undefined

const settings = (url: string) => ({
  PATH: process.env["PATH"],
  SystemRoot: process.env["SystemRoot"],
  DATABASE_URL: url,
})

const ListeningAddress = Schema.Struct({ port: Schema.Number })

const freePort = async () => {
  const server = createServer().listen(0, "127.0.0.1")
  await once(server, "listening")
  const { port } = Schema.decodeUnknownSync(ListeningAddress)(server.address())
  server.close()

  return port
}

const answers = async (program: ChildProcess, url: string) => {
  for (let attempt = 0; attempt < 100 && program.exitCode === null; attempt++) {
    const response = await fetch(url).catch(() => undefined)

    if (response !== undefined) return response

    await delay(200)
  }

  return undefined
}

it.effect.skipIf(notGiven)("migrates an empty database and starts the API from a build", () =>
  withTemporaryDatabase(databaseUrl!, (client, url) =>
    Effect.gen(function* () {
      const folder = resolve(build!)

      yield* Effect.promise(() =>
        promisify(execFile)(process.execPath, ["runtime/migrator.js"], {
          cwd: folder,
          env: settings(url),
        }),
      )

      const journals = yield* Effect.promise(
        () => client<{ name: string }[]>`
          select table_name as name from information_schema.tables
          where table_schema = 'system' and table_name like 'extension_migrations_%'
          order by 1
        `,
      )

      assert.deepStrictEqual(
        journals.map(({ name }) => name),
        ErpModules.filter(
          ({ layer, name }) =>
            layer === "extensions" && existsSync(`extensions/${name}/db/migrations`),
        )
          .map(({ name }) => `extension_migrations_${name.replaceAll("-", "_")}`)
          .toSorted(),
      )

      const port = yield* Effect.promise(freePort)

      const health = yield* Effect.acquireUseRelease(
        Effect.sync(() =>
          spawn(process.execPath, ["runtime/api.js"], {
            cwd: folder,
            env: { ...settings(url), PORT: String(port) },
            stdio: "ignore",
          }),
        ),
        (api) => Effect.promise(() => answers(api, `http://127.0.0.1:${port}/health`)),
        (api) => Effect.sync(() => api.kill("SIGKILL")),
      )

      assert.strictEqual(health?.status, 200)
      assert.isTrue(existsSync(`${folder}/frontend/index.html`))

      for (const name of ["LICENSE", "NOTICE", "THIRD-PARTY-LICENSES.txt"]) {
        assert.isTrue(existsSync(`${folder}/${name}`), name)
      }
    }),
  ),
)
