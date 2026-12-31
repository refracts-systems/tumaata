import { assert, it } from "@effect/vitest"
import { build } from "esbuild"
import * as Effect from "effect/Effect"

const entryPoints = [
  "erp/runtime/api/mod.ts",
  "erp/runtime/spreadsheet/xlsx-child.ts",
  "erp/runtime/worker/mod.ts",
  "erp/runtime/worker/event-delivery-main.ts",
  "erp/runtime/worker/situations-jobs-main.ts",
  "erp/runtime/worker/email-main.ts",
  "erp/runtime/migrator/mod.ts",
]

// ADR-0291: the models, the solver, and the cluster host are development dependencies.
it.effect("no production program loads the domain model packages", () =>
  Effect.gen(function* () {
    const { metafile } = yield* Effect.promise(() =>
      build({
        entryPoints,
        bundle: true,
        platform: "node",
        format: "esm",
        packages: "external",
        write: false,
        metafile: true,
        outdir: "out",
        logLevel: "silent",
      }),
    )

    const imported = Object.values(metafile.inputs).flatMap((input) =>
      input.imports.map((edge) => edge.original ?? edge.path),
    )

    // The graph was read: the programs load Effect.
    assert.isTrue(imported.some((path) => path.startsWith("effect/")))

    assert.deepStrictEqual(
      imported.filter((path) => path.startsWith("@alchemy.run/") || /^alchemy(\/|$)/u.test(path)),
      [],
    )
  }),
)
