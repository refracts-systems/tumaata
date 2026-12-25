import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { gzipSync } from "node:zlib"

import { isMain } from "./entrypoint.ts"

/**
 * Builds the document engine (ADR-0235) into `engine.wasm.gz` and records what it was built from.
 * The module is committed, so that only a change of the engine needs Rust. `--check` builds it again
 * and fails when the committed module is not what its source gives.
 */

const engine = resolve(import.meta.dirname, "../framework/platform/document-engine")
const crate = join(engine, "crate")
const modulePath = join(engine, "engine.wasm.gz")
const recordPath = join(engine, "engine.json")

const sha256 = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex")

/** Every file that decides the bytes of the module. */
const sourceFiles = () => [
  "Cargo.lock",
  "Cargo.toml",
  "rust-toolchain.toml",
  ...readdirSync(join(crate, "src"))
    .toSorted()
    .map((name) => `src/${name}`),
]

export const engineSourceHash = () =>
  sha256(
    sourceFiles()
      .map((name) => `${name} ${sha256(readFileSync(join(crate, name)))}`)
      .join("\n"),
  )

export const engineRecord = (): { readonly source: string; readonly module: string } =>
  JSON.parse(readFileSync(recordPath, "utf8"))

export const committedModule = () => readFileSync(modulePath)

const buildModule = () => {
  const target = "wasm32-unknown-unknown"

  execFileSync("cargo", ["build", "--release", "--locked", "--target", target], {
    cwd: crate,
    stdio: "inherit",
    env: {
      ...process.env,
      // Paths end up in panic messages; without them the same source gives the same bytes anywhere.
      RUSTFLAGS: `--remap-path-prefix=${process.env["CARGO_HOME"] ?? join(homedir(), ".cargo")}=/cargo --remap-path-prefix=${crate}=/engine`,
    },
  })

  return readFileSync(join(crate, "target", target, "release/tumaata_document_engine.wasm"))
}

if (isMain(import.meta.url)) {
  const built = buildModule()
  const record = { source: engineSourceHash(), module: sha256(built) }

  if (process.argv.includes("--check")) {
    if (engineRecord().module !== record.module) {
      console.error("engine.wasm.gz is not what the engine's source builds")
      process.exit(1)
    }
  } else {
    writeFileSync(modulePath, gzipSync(built, { level: 9 }))
    writeFileSync(recordPath, `${JSON.stringify(record, undefined, 2)}\n`)
  }
}
