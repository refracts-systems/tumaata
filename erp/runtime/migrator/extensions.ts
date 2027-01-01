import { stat } from "node:fs/promises"

import * as Effect from "effect/Effect"
import type { Sql } from "postgres"

import { validateModuleRegistry } from "../../../framework/modules/module/mod.ts"
import { MigrationFailure, runMigrations } from "../../../framework/platform/mod.ts"
import { ErpModules } from "../modules.gen.ts"

type Extension = { readonly name: string; readonly dependsOn: ReadonlyArray<string> }

/** Installed extensions with a migration chain, each after the extensions it depends on. */
export const orderExtensions = (modules: ReadonlyArray<Extension>) => {
  const byName = new Map(modules.map((module) => [module.name, module]))
  const ordered: string[] = []
  const visiting = new Set<string>()

  const visit = (name: string) => {
    if (ordered.includes(name) || !byName.has(name)) return

    if (visiting.has(name)) throw new Error(`extension dependency cycle at ${name}`)

    visiting.add(name)

    for (const dependency of byName.get(name)!.dependsOn.toSorted()) visit(dependency)

    visiting.delete(name)
    ordered.push(name)
  }

  for (const name of [...byName.keys()].toSorted()) visit(name)

  return ordered
}

const journalOf = (name: string) => `extension_migrations_${name.replaceAll("-", "_")}`

const hasChain = (directory: string) =>
  stat(directory).then(
    (info) => info.isDirectory(),
    () => false,
  )

/** The chain of each installed extension that has one, in the order in which they run. */
export const extensionChains = Effect.promise(async () => {
  const names = orderExtensions(ErpModules.filter((module) => module.layer === "extensions"))

  const chains = names.map((name) => ({
    directory: `extensions/${name}/db/migrations`,
    journal: journalOf(name),
  }))

  const present = await Promise.all(chains.map(({ directory }) => hasChain(directory)))

  return chains.filter((_, index) => present[index])
})

/** Runs each installed extension's own chain, after the core chain (ADR-0136). */
export const runExtensionMigrations = (client: Sql) =>
  Effect.flatMap(
    extensionChains,
    Effect.forEach(({ directory, journal }) => runMigrations(client, directory, journal), {
      discard: true,
    }),
  )

/** Modules that do not fit together, or not this version of tumaata, are refused before any change. */
const requireFittingModules = Effect.suspend(() => {
  const problems = validateModuleRegistry(ErpModules)

  return problems.length === 0
    ? Effect.void
    : Effect.fail(new MigrationFailure({ filename: "modules", cause: problems.join("; ") }))
})

export const runAllMigrations = (client: Sql) =>
  requireFittingModules.pipe(
    Effect.andThen(runMigrations(client)),
    Effect.andThen(runExtensionMigrations(client)),
  )
