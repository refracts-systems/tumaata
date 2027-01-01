import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

import { thirdPartyLicenses } from "./licenses.ts"
import { allFontFiles } from "../../framework/platform/document-engine/src/fonts.ts"

// Keep gate comparisons portable: Windows `realpath` returns backslash-separated paths.
const toPosixPath = (value: string) => value.replace(/\\/gu, "/")

type ArtifactFile = {
  readonly path: string
  readonly size: number
  readonly sha256: string
}

type Artifact = {
  readonly id: string
  readonly kind: "node-bundle" | "migration-assets" | "runtime-assets" | "vite-dist"
  readonly source: string
  readonly path: string
  readonly files: readonly ArtifactFile[]
}

const root = toPosixPath(resolve())
const revision = await run("git", ["rev-parse", "HEAD"])
const output = process.argv.slice(2)[0] ?? `deploy/artifacts/output/${revision}`
const outputPath = toPosixPath(await realpath(await ensureDirectory(output)))

if (!outputPath.startsWith(`${root}/deploy/artifacts/`)) {
  throw new Error("artifact output must remain under deploy/artifacts/")
}

await rm(outputPath, { recursive: true })

await mkdir(outputPath, { recursive: true })

// The folder is laid out so that the files of the repository are found by the same relative paths:
// run the programs with this folder as the working directory, such as `node runtime/migrator.js`.
const bundles = [
  ["api", "erp/runtime/api/mod.ts"],
  // The API starts this file from its own folder (`xlsx-reader.ts`).
  ["xlsx-child", "erp/runtime/spreadsheet/xlsx-child.ts"],
  ["worker", "erp/runtime/worker/mod.ts"],
  ["event-worker", "erp/runtime/worker/event-delivery-main.ts"],
  ["situations-worker", "erp/runtime/worker/situations-jobs-main.ts"],
  ["email-worker", "erp/runtime/worker/email-main.ts"],
  // The worker starts this file from its own folder (`invoice-render-isolated.ts`).
  ["invoice-render-child", "erp/runtime/worker/invoice-render-child.ts"],
  ["sign-in-history", "erp/runtime/worker/sign-in-history-main.ts"],
  ["upkeep", "erp/runtime/worker/upkeep-main.ts"],
  ["bootstrap", "erp/runtime/auth/bootstrap.ts"],
  ["migrator", "erp/runtime/migrator/mod.ts"],
  ["rehearse", "erp/runtime/migrator/rehearse.ts"],
] as const

const requireBanner =
  'import { createRequire as createBundleRequire } from "node:module"; const require = createBundleRequire(import.meta.url);'

const bundledFiles: string[] = []

const temporary = await mkdtemp(join(tmpdir(), "tumaata-build-"))

for (const [name, entrypoint] of bundles) {
  const metafile = join(temporary, `${name}.json`)

  await run("pnpm", [
    "exec",
    "esbuild",
    entrypoint,
    "--bundle",
    "--platform=node",
    "--format=esm",
    // Packages in CommonJS form load Node's own modules with `require`, which an ES module lacks.
    `--banner:js=${requireBanner}`,
    `--metafile=${metafile}`,
    `--outfile=${outputPath}/runtime/${name}.js`,
  ])

  bundledFiles.push(...Object.keys(JSON.parse(await readFile(metafile, "utf8")).inputs))
}

const extensions = (await readdir("extensions", { withFileTypes: true }))
  .filter((entry) => entry.isDirectory() && existsSync(`extensions/${entry.name}/db/migrations`))
  .map((entry) => entry.name)
  .sort()

const migrationFolders = [
  "db/migrations",
  ...extensions.map((name) => `extensions/${name}/db/migrations`),
]

for (const folder of migrationFolders) await copyMigrations(folder, `${outputPath}/${folder}`)

// What the programs read at run time: the schema of their settings with the tool that loads it, the
// layout engine, and its fonts.
const settings = await readFile(".env.schema", "utf8")

if (!settings.includes("TUMAATA_UPGRADE_POLICY=direct")) throw new Error("no upgrade policy")

// Development upgrades directly; a build may hold the data of a company, so it asks for a rehearsal.
await writeFile(
  `${outputPath}/.env.schema`,
  settings.replace("TUMAATA_UPGRADE_POLICY=direct", "TUMAATA_UPGRADE_POLICY=rehearsed"),
)

for (const name of ["LICENSE", "NOTICE"]) await copyFile(name, `${outputPath}/${name}`)

const webPackages: Record<
  string,
  ReadonlyArray<{ readonly paths: ReadonlyArray<string> }>
> = JSON.parse(
  await run("pnpm", ["--filter", "@tumaata/web", "licenses", "list", "--prod", "--json"]),
)

// The web application is bundled by another tool: a second build names its source files. Styles are not
// among them, so the packages that bring only styles are named here.
const webMaps = join(temporary, "web")

await run("pnpm", ["--filter", "@tumaata/web", "run", "build", "--sourcemap", "--outDir", webMaps])

for (const file of await describeTree(webMaps)) {
  if (!file.path.endsWith(".map")) continue

  const { sources }: { readonly sources: ReadonlyArray<string> } = JSON.parse(
    await readFile(join(webMaps, file.path), "utf8"),
  )

  // The paths are relative to a folder that the bundler chose; what follows the repository's root is certain.
  bundledFiles.push(
    ...sources.flatMap(
      (source) => /(?:node_modules\/\.pnpm|packages)\/.*/u.exec(source)?.[0] ?? [],
    ),
  )
}

await writeFile(
  `${outputPath}/THIRD-PARTY-LICENSES.txt`,
  thirdPartyLicenses(bundledFiles, [
    "apps/web/node_modules/@phosphor-icons/web",
    "apps/web/node_modules/tailwindcss",
    ...Object.values(webPackages).flatMap((found) => found.flatMap(({ paths }) => paths)),
    "node_modules/varlock",
    ...new Set(allFontFiles.map((file) => `node_modules/@expo-google-fonts/${file.split("/")[0]}`)),
  ]),
)

await mkdir(`${outputPath}/document-engine`)

await copyFile(
  "framework/platform/document-engine/engine.wasm.gz",
  `${outputPath}/document-engine/engine.wasm.gz`,
)

await copyTree("node_modules/varlock", `${outputPath}/node_modules/varlock`)

for (const file of allFontFiles) {
  const [family] = file.split("/")
  const target = `${outputPath}/node_modules/@expo-google-fonts`
  await mkdir(dirname(`${target}/${file}`), { recursive: true })
  await copyFile(`node_modules/@expo-google-fonts/${file}`, `${target}/${file}`)

  await copyFile(
    `node_modules/@expo-google-fonts/${family}/package.json`,
    `${target}/${family}/package.json`,
  )
}

await run("pnpm", [
  "--filter",
  "@tumaata/web",
  "run",
  "build",
  "--outDir",
  `${outputPath}/frontend`,
])

const artifacts: Artifact[] = []

for (const [name, entrypoint] of bundles) {
  artifacts.push({
    id: name,
    kind: "node-bundle",
    source: entrypoint,
    path: relativeToRoot(`${outputPath}/runtime/${name}.js`),
    files: [await describeFile(`${outputPath}/runtime/${name}.js`)],
  })
}

for (const folder of migrationFolders) {
  artifacts.push({
    id: folder === "db/migrations" ? "migrations" : `migrations-${folder.split("/")[1]}`,
    kind: "migration-assets",
    source: folder,
    path: relativeToRoot(`${outputPath}/${folder}`),
    files: await describeTree(`${outputPath}/${folder}`),
  })
}

for (const [id, source] of [
  ["document-engine", "framework/platform/document-engine"],
  ["runtime-packages", "node_modules"],
] as const) {
  const folder = id === "document-engine" ? id : source

  artifacts.push({
    id,
    kind: "runtime-assets",
    source,
    path: relativeToRoot(`${outputPath}/${folder}`),
    files: await describeTree(`${outputPath}/${folder}`),
  })
}

artifacts.push({
  id: "frontend",
  kind: "vite-dist",
  source: "apps/web",
  path: relativeToRoot(`${outputPath}/frontend`),
  files: await describeTree(`${outputPath}/frontend`),
})

const manifest = {
  schemaVersion: 1,
  // The product version when a release is built, and nothing for a build of any other commit.
  release: process.env["RELEASE_TAG"] || null,
  sourceRevision: revision,
  lockfile: {
    path: "pnpm-lock.yaml",
    sha256: await hashFile("pnpm-lock.yaml"),
  },
  toolchain: {
    node: await run("node", ["--version"]),
    esbuild: await run("pnpm", ["exec", "esbuild", "--version"]).then(
      (v) => v.split("\n").at(-1) ?? v,
    ),
    frontend: "Vite via pnpm --filter @tumaata/web run build",
  },
  build: {
    commands: [
      ...bundles.map(
        ([, entrypoint]) => `pnpm exec esbuild --bundle --platform=node --format=esm ${entrypoint}`,
      ),
      "pnpm --filter @tumaata/web run build",
    ],
    migrations:
      "the migrations of the core and of each extension keep their paths, without the snapshots of the generator",
  },
  artifacts,
  sourceOnlyCaveat:
    "Historical source-only tags remain source-only; this manifest describes the artifact-backed build path.",
}

await mkdir("deploy/artifacts", { recursive: true })

const manifestText = `${JSON.stringify(manifest, null, 2)}\n`

await writeFile("deploy/artifacts/manifest.json", manifestText, "utf8")

await writeFile(`${outputPath}/manifest.json`, manifestText, "utf8")

console.log(JSON.stringify({ sourceRevision: revision, artifactRoot: relativeToRoot(outputPath) }))

async function run(command: string, args: readonly string[]): Promise<string> {
  const result = spawnSync(command, [...args], {
    encoding: "utf8",
    // pnpm resolves through pnpm.cmd on Windows, so it needs a shell there;
    // git resolves natively.
    shell: process.platform === "win32" && (command === "pnpm" || command === "npx"),
  })

  const stdout = (result.stdout ?? "").trim()

  if (result.status !== 0) {
    const stderr = (result.stderr ?? "").trim()
    throw new Error(`${command} ${args.join(" ")} failed: ${stderr || stdout}`)
  }

  return stdout
}

async function ensureDirectory(path: string): Promise<string> {
  await mkdir(path, { recursive: true })

  return path
}

async function copyTree(source: string, destination: string): Promise<void> {
  await mkdir(destination, { recursive: true })

  for (const entry of await readdir(source, { withFileTypes: true })) {
    const sourcePath = `${source}/${entry.name}`
    const destinationPath = `${destination}/${entry.name}`

    if (entry.isDirectory()) {
      await copyTree(sourcePath, destinationPath)
    } else if (entry.isFile()) {
      await copyFile(sourcePath, destinationPath)
    }
  }
}

/** The migrator reads the SQL only; the snapshots are for the generator and are ten times as large. */
async function copyMigrations(source: string, destination: string): Promise<void> {
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue

    await mkdir(`${destination}/${entry.name}`, { recursive: true })

    await copyFile(
      `${source}/${entry.name}/migration.sql`,
      `${destination}/${entry.name}/migration.sql`,
    )
  }
}

async function describeTree(directory: string, relative = ""): Promise<ArtifactFile[]> {
  const files: ArtifactFile[] = []

  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`
    const child = relative === "" ? entry.name : `${relative}/${entry.name}`

    if (entry.isDirectory()) {
      files.push(...(await describeTree(path, child)))
    } else if (entry.isFile()) {
      files.push({
        path: child,
        size: (await stat(path)).size ?? 0,
        sha256: await hashFile(path),
      })
    }
  }

  return files.sort((left, right) => left.path.localeCompare(right.path))
}

async function describeFile(path: string): Promise<ArtifactFile> {
  return {
    path: path.slice(path.lastIndexOf("/") + 1),
    size: (await stat(path)).size ?? 0,
    sha256: await hashFile(path),
  }
}

async function hashFile(path: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await readFile(path))

  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

function relativeToRoot(path: string): string {
  if (!path.startsWith(`${root}/`)) throw new Error(`path is outside repository: ${path}`)

  return path.slice(root.length + 1)
}
