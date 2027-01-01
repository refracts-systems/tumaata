// Tailwind emits nothing for a class it does not know, so this check holds the interface to the
// theme's tokens (ADR-0142). Inside apps/web/src/ui every class must be a utility of tumaata's theme
// and none may be arbitrary; outside it no utility may appear at all.
import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, resolve } from "node:path"
import * as ts from "./typescript.ts"

import { isMain } from "./entrypoint.ts"
import { collectSourceFiles, type SourceFile } from "./source-files.ts"

const theme = "apps/web/src/ui/theme/tailwind.css"
// Tailwind is a dependency of the web app, so it is resolved from there.

const webRequire = createRequire(resolve("apps/web/package.json"))

export type IsUtility = (name: string) => boolean

/** The one entry point used here; Tailwind marks it unstable, and its version is pinned. */
type Tailwind = Readonly<{
  __unstable__loadDesignSystem: (
    css: string,
    options: {
      base: string
      loadStylesheet: (
        id: string,
        base: string,
      ) => Promise<{ path: string; base: string; content: string }>
    },
  ) => Promise<{ candidatesToCss: (names: string[]) => (string | null)[] }>
}>

/** Asks Tailwind's own design system, built from tumaata's theme, whether a class generates CSS. */
export const loadUtilities = async (): Promise<IsUtility> => {
  const tailwind: Tailwind = webRequire("tailwindcss")

  const loadStylesheet = async (id: string, base: string) => {
    const path = id.startsWith(".") ? resolve(base, id) : webRequire.resolve(id)

    return { path, base: dirname(path), content: await readFile(path, "utf8") }
  }

  const system = await tailwind.__unstable__loadDesignSystem(await readFile(theme, "utf8"), {
    base: resolve(dirname(theme)),
    loadStylesheet,
  })

  return (name) => system.candidatesToCss([name])[0] !== null
}

// `group` and `peer` mark an element for a descendant's variant and have no CSS of their own.
const marker = /^(?:group|peer)(?:\/[\w-]+)?$/
const arbitrary = /[[\]()]/
const mergers = new Set(["cn", "tv"])

const comparisons = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
])

// Inside `tv`, these hold variant names rather than classes, except for their own `class` entry.
const variantSelections = new Set(["defaultVariants", "compoundVariants", "compoundSlots"])

const propertyName = (node: ts.PropertyAssignment) =>
  ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) ? node.name.text : ""

const isMergerCall = (node: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) && ts.isIdentifier(node.expression) && mergers.has(node.expression.text)

// A compared value, a lookup key, and the arguments of a recipe such as `control({ kind: "input" })`
// are not class names.
const holdsNoClasses = (node: ts.Node): boolean =>
  (ts.isBinaryExpression(node) && comparisons.has(node.operatorToken.kind)) ||
  ts.isElementAccessExpression(node) ||
  (ts.isCallExpression(node) && !isMergerCall(node))

/** Every string that ends up as a class name under `node`. */
const classStrings = (node: ts.Node, found: string[]): void => {
  const text = ts.stringText(node)

  if (text !== undefined) {
    found.push(text)
  } else if (ts.isPropertyAssignment(node)) {
    const read = variantSelections.has(propertyName(node)) ? selectionClasses : classStrings

    read(node.initializer, found)
  } else if (!holdsNoClasses(node)) {
    node.forEachChild((child) => classStrings(child, found))
  }
}

const selectionClasses = (node: ts.Node, found: string[]): void => {
  if (ts.isPropertyAssignment(node) && ["class", "className"].includes(propertyName(node))) {
    classStrings(node.initializer, found)
  } else {
    node.forEachChild((child) => selectionClasses(child, found))
  }
}

const isClassNameWrite = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) &&
  node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
  ts.isPropertyAccessExpression(node.left) &&
  node.left.name.text === "className"

/** What `node` itself assigns as classes, or undefined when it only contains other nodes. */
const classesAt = (node: ts.Node, source: ts.SourceFile): readonly ts.Node[] | undefined => {
  if (ts.isJsxAttribute(node) && ["class", "classList"].includes(node.name.getText(source))) {
    return node.initializer ? [node.initializer] : []
  }

  if (isClassNameWrite(node)) return [node.right]

  return isMergerCall(node) ? node.arguments : undefined
}

/** The class expressions of a file: `class` attributes, `className` writes, and `cn`/`tv` calls. */
const classExpressions = (file: SourceFile): readonly ts.Node[] => {
  const source = ts.parseSource(file.path, file.source)
  const found: ts.Node[] = []

  const visit = (node: ts.Node): void => {
    const classes = classesAt(node, source)

    if (classes === undefined) node.forEachChild(visit)
    else found.push(...classes)
  }

  visit(source)

  return found
}

const isChecked = (path: string) =>
  path.startsWith("apps/web/src/") &&
  !/^apps\/web\/src\/(?:experiments|ui\/generated|shared\/contracts\/generated)\//.test(path) &&
  !/\.test\.tsx?$/.test(path)

export const analyzeClasses = (file: SourceFile, isUtility: IsUtility): readonly string[] => {
  const path = file.path.replaceAll("\\", "/")

  if (!isChecked(path)) return []

  const strings: string[] = []

  for (const expression of classExpressions(file)) classStrings(expression, strings)

  const names = strings.flatMap((value) => value.split(/\s+/)).filter(Boolean)
  const inUi = path.startsWith("apps/web/src/ui/")

  return [...new Set(names)].flatMap((name) => {
    if (!inUi) {
      return arbitrary.test(name) || isUtility(name)
        ? [`${path}: utility classes belong in apps/web/src/ui: ${name}`]
        : []
    }

    if (arbitrary.test(name)) return [`${path}: arbitrary value or variant: ${name}`]

    return marker.test(name) || isUtility(name)
      ? []
      : [`${path}: not a class of the theme: ${name}`]
  })
}

if (isMain(import.meta.url)) {
  const isUtility = await loadUtilities()
  const files = await collectSourceFiles("apps/web/src", [".ts", ".tsx"])
  const failures = files.flatMap((file) => analyzeClasses(file, isUtility))

  if (failures.length > 0) {
    console.error(failures.join("\n"))
    process.exit(1)
  }
}
