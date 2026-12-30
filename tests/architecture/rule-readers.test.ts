import { assert, it } from "@effect/vitest"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import * as Effect from "effect/Effect"

import { RuleReadersLive } from "../../erp/runtime/adapters/rule-readers.ts"
import { RuleReaders } from "../../framework/modules/authorization/mod.ts"

const sources = (...folders: ReadonlyArray<string>) =>
  execFileSync("git", ["ls-files", ...folders], { encoding: "utf8" })
    .split("\n")
    .filter((path) => path.endsWith(".ts") && path.includes("/src/") && !path.endsWith(".test.ts"))
    .map((path) => readFileSync(path, "utf8"))

// ADR-0277: a kind of rule without a reader is kept but nobody can read it.
it.effect("names a known capability for every kind of rule whose changes are kept", () =>
  Effect.gen(function* () {
    const readers = yield* RuleReaders
    const texts = sources("framework/modules", "erp/modules", "extensions")

    const kept = texts
      .filter((text) => /\b(?:changeRule|recordRuleChange)\(/.test(text))
      .flatMap((text) =>
        [...text.matchAll(/\brule: "([a-z_]+\.[a-z_]+)"/g)].map(([, rule]) => rule!),
      )

    assert.deepStrictEqual(Object.keys(readers).toSorted(), [...new Set(kept)].toSorted())

    for (const capability of Object.values(readers)) {
      assert.isTrue(
        texts.some((text) => text.includes(`: "${capability}"`)),
        capability,
      )
    }
  }).pipe(Effect.provide(RuleReadersLive)),
)
