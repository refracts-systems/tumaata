import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"

import * as Schema from "effect/Schema"
import * as SchemaTransformation from "effect/SchemaTransformation"

import { isMain } from "../entrypoint.ts"

/**
 * The license texts of everything that a build contains and tumaata did not write. Most of these licenses
 * ask that their text travels with every copy. Run this file to record the crates of the document engine
 * again after its `Cargo.lock` changed; that needs Rust, so the result is committed.
 */
type Package = {
  readonly name: string
  readonly license: string
  readonly author: string
  readonly folder: string
}

const root = resolve(import.meta.dirname, "../..")
const crate = join(root, "framework/platform/document-engine/crate")
const cratesFile = join(root, "licenses/document-engine/crates.txt")
const rule = "=".repeat(80)

const mitText = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`

const isLicenseText = (name: string) => /^(licen[cs]e|copying|notice|unlicense)/iu.test(name)

const textOf = ({ folder, license, author }: Package) => {
  const texts = readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && isLicenseText(entry.name))
    .map(({ name }) => readFileSync(join(folder, name), "utf8").trim())
    .toSorted()

  if (texts.length > 0) return texts.join("\n\n")

  const holder = author === "" ? "" : `, by ${author}`

  const where = license.includes("Apache-2.0")
    ? "The text of the Apache License 2.0 is in LICENSE."
    : license === "MIT"
      ? mitText
      : "It puts no condition on copies."

  if (!/Apache-2\.0|^(?:MIT|Unlicense|0BSD.*)$/u.test(license)) {
    throw new Error(`${folder} needs the text of ${license}`)
  }

  return `The package carries no license text. It is published under ${license}${holder}.\n\n${where}`
}

/** Packages that share one text are listed above it together. */
const describe = (packages: ReadonlyArray<Package>) => {
  const byText = new Map<string, string[]>()

  for (const found of packages.toSorted((a, b) => (a.name < b.name ? -1 : 1))) {
    const text = textOf(found).replace(/\r\n/gu, "\n")
    const names = byText.get(text) ?? []
    names.push(`${found.name} (${found.license})`)
    byText.set(text, names)
  }

  return [...byText]
    .map(([text, names]) => `${rule}\n${[...new Set(names)].join("\n")}\n${rule}\n\n${text}\n`)
    .join("\n")
}

const PackageFile = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.String,
    version: Schema.String,
    license: Schema.String,
    author: Schema.optionalKey(
      Schema.Union([
        Schema.Struct({ name: Schema.String }),
        Schema.String.pipe(
          Schema.decodeTo(
            Schema.Struct({ name: Schema.String }),
            SchemaTransformation.transform({
              decode: (name) => ({ name }),
              encode: ({ name }) => name,
            }),
          ),
        ),
      ]),
    ),
  }),
)

const readPackage = (folder: string): Package => {
  const { name, version, license, author } = Schema.decodeUnknownSync(PackageFile)(
    readFileSync(join(folder, "package.json"), "utf8"),
  )

  return { name: `${name} ${version}`, license, author: author?.name ?? "", folder }
}

/** The package that a bundled file belongs to, or nothing for a file of tumaata. */
const packageFolderOf = (input: string) =>
  /^(?:.*node_modules\/(?:@[^/]+\/)?[^/]+|packages\/[^/]+)(?=\/)/u.exec(input)?.[0]

const lockOfCrates = () =>
  createHash("sha256")
    .update(readFileSync(join(crate, "Cargo.lock")))
    .digest("hex")

const committedCrates = () => {
  const text = readFileSync(cratesFile, "utf8")

  if (!text.startsWith(`Cargo.lock ${lockOfCrates()}\n`)) {
    throw new Error("the crates changed: run `node tooling/production/licenses.ts`")
  }

  return text.slice(text.indexOf("\n") + 1).trimStart()
}

const otherTexts = () =>
  readdirSync(join(root, "licenses"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && join(entry.parentPath, entry.name) !== cratesFile)
    .map((entry) => join(entry.parentPath, entry.name))
    .toSorted()
    .map((path) => {
      const name = path.slice(root.length + "/licenses/".length).replaceAll("\\", "/")

      return `${rule}\n${name}\n${rule}\n\n${readFileSync(path, "utf8").trim()}\n`
    })
    .join("\n")

/** Everything in a build, from the files that were bundled and the folders that were copied or built. */
export const thirdPartyLicenses = (
  bundledFiles: ReadonlyArray<string>,
  packageFolders: ReadonlyArray<string>,
) => {
  const folders = new Set([
    ...bundledFiles.flatMap((file) => packageFolderOf(file) ?? []),
    ...packageFolders,
  ])

  return [
    "tumaata is under the Apache License 2.0; see LICENSE. This build also contains the following work of others.\n",
    describe([...folders].map(readPackage)),
    otherTexts(),
    committedCrates(),
  ].join("\n")
}

const recordCrates = () => {
  const cargo = (...args: string[]) =>
    execFileSync("cargo", [...args], { cwd: crate, encoding: "utf8", maxBuffer: 1 << 26 })

  const tree = ["tree", "--locked", "--edges", "normal,no-proc-macro", "--prefix", "none"]
  const inModule = cargo(...tree, "--target", "wasm32-unknown-unknown", "--format", "{p}|{l}|{r}")
  const registry = join(process.env["CARGO_HOME"] ?? join(homedir(), ".cargo"), "registry/src")
  const [index] = readdirSync(registry)
  const packages = new Map<string, Package>()

  for (const line of inModule.trim().split("\n")) {
    const [id = "", license = "", repository = ""] = line.replace(/ \(\*\)$/u, "").split("|")
    const [name, version] = id.split(" ")

    if (name === undefined || version === undefined || name.startsWith("tumaata-")) continue

    packages.set(id, {
      name: `${name} ${version.slice(1)}`,
      license,
      author: repository && `the authors of ${repository}`,
      folder: join(registry, index!, `${name}-${version.slice(1)}`),
    })
  }

  writeFileSync(cratesFile, `Cargo.lock ${lockOfCrates()}\n\n${describe([...packages.values()])}`)
}

if (isMain(import.meta.url)) recordCrates()
