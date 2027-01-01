import * as Predicate from "effect/Predicate"
import { readdir, stat } from "node:fs/promises"
import * as ts from "./typescript.ts"

import { isMain } from "./entrypoint.ts"
import { collectSourceFiles, type SourceFile } from "./source-files.ts"
import { hasErrnoCode } from "./errno.ts"

const sourceRoots = ["apps", "framework", "erp", "extensions", "tests", "tooling"] as const

// Module packages live in these roots (ADR-0091): framework modules, the flagship ERP, extensions.
const packageRoots = ["framework/modules", "erp/modules", "extensions"] as const
const packagePath = /^((?:framework\/modules|erp\/modules|extensions)\/[^/]+)\/(.+)$/

const normalizePath = (path: string) => path.replaceAll("\\", "/")

export type ModuleImport = {
  readonly specifier: string
  readonly typeOnly: boolean
}

const namedBindingsAreTypeOnly = (bindings: ts.NamedImportBindings | undefined) =>
  bindings !== undefined &&
  ts.isNamedImports(bindings) &&
  bindings.elements.length > 0 &&
  bindings.elements.every((element) => element.isTypeOnly)

const namedExportsAreTypeOnly = (clause: ts.NamedExports | undefined) =>
  clause !== undefined &&
  clause.elements.length > 0 &&
  clause.elements.every((element) => element.isTypeOnly)

const importedModule = (node: ts.ImportDeclaration): ModuleImport | undefined =>
  ts.isStringLiteral(node.moduleSpecifier)
    ? {
        specifier: node.moduleSpecifier.text,
        typeOnly:
          node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword ||
          namedBindingsAreTypeOnly(node.importClause?.namedBindings),
      }
    : undefined

const exportsOnlyTypes = ({ isTypeOnly, exportClause }: ts.ExportDeclaration) =>
  isTypeOnly ||
  (exportClause !== undefined &&
    ts.isNamedExports(exportClause) &&
    namedExportsAreTypeOnly(exportClause))

const exportedModule = (node: ts.ExportDeclaration): ModuleImport | undefined =>
  node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)
    ? { specifier: node.moduleSpecifier.text, typeOnly: exportsOnlyTypes(node) }
    : undefined

const importedType = ({ argument }: ts.ImportTypeNode): ModuleImport | undefined =>
  ts.isLiteralTypeNode(argument) && ts.isStringLiteral(argument.literal)
    ? { specifier: argument.literal.text, typeOnly: true }
    : undefined

const loadsModule = ({ expression }: ts.CallExpression) =>
  expression.kind === ts.SyntaxKind.ImportKeyword ||
  (ts.isIdentifier(expression) && expression.text === "require")

const loadedModule = (node: ts.CallExpression): ModuleImport | undefined => {
  const [module] = node.arguments

  return loadsModule(node) && module !== undefined && ts.isStringLiteral(module)
    ? { specifier: module.text, typeOnly: false }
    : undefined
}

/** The module a node names, in any of the ways TypeScript and Node have. */
const importOf = (node: ts.Node): ModuleImport | undefined => {
  if (ts.isImportDeclaration(node)) return importedModule(node)

  if (ts.isExportDeclaration(node)) return exportedModule(node)

  if (ts.isImportTypeNode(node)) return importedType(node)

  return ts.isCallExpression(node) ? loadedModule(node) : undefined
}

export const extractModuleImports = (file: SourceFile): readonly ModuleImport[] => {
  const imports: ModuleImport[] = []
  const source = ts.parseSource(file.path, file.source)

  const visit = (node: ts.Node): void => {
    const found = importOf(node)

    if (found !== undefined) imports.push(found)

    node.forEachChild(visit)
  }

  visit(source)

  return imports
}

export const extractModuleSpecifiers = (file: SourceFile | string): readonly string[] => {
  const imports = Predicate.isString(file)
    ? extractModuleImports({ path: "module.ts", source: file })
    : extractModuleImports(file)

  return [...new Set(imports.map(({ specifier }) => specifier))]
}

export const resolveLocal = (file: string, specifier: string): string | undefined => {
  if (specifier.startsWith("@tumaata/")) {
    const [name, ...path] = specifier.slice("@tumaata/".length).split("/")

    return name === undefined || name === ""
      ? undefined
      : `framework/modules/${name}/${path.length > 0 ? path.join("/") : "mod.ts"}`
  }

  if (specifier.startsWith("@/") || specifier.startsWith("~/")) {
    return `apps/web/src/${specifier.slice(2)}`
  }

  if (!specifier.startsWith(".")) return undefined

  return decodeURIComponent(new URL(specifier, `file:///${normalizePath(file)}`).pathname.slice(1))
}

const packageTarget = (file: string, specifier: string) => {
  const resolved = resolveLocal(file, specifier)

  if (resolved === undefined) return undefined
  const target = normalizePath(resolved).match(packagePath)

  return target === null ? undefined : { name: target[1]!, path: target[2]! }
}

const containingPackage = (path: string) => normalizePath(path).match(packagePath)?.[1]

const isPublicEntry = (path: string) => path === "mod.ts" || path === "mod.tsx"

// A module's HTTP adapter (ADR-0094) and what an extension installs (ADR-0309) are entry points reserved for the
// composition root.
const entryFailure = (path: string, target: { readonly name: string; readonly path: string }) => {
  if (target.path !== "http.ts" && target.path !== "runtime.ts")
    return `must use ${target.name}/mod.ts`

  return /^(?:erp\/runtime|tests|tooling)\//.test(path)
    ? undefined
    : `only the composition root may import ${target.name}/${target.path}`
}

const importFailure = (path: string, specifier: string, packages: ReadonlySet<string>) => {
  const target = packageTarget(path, specifier)

  if (target === undefined) return undefined

  if (!packages.has(target.name)) return `${path}: import references unknown package ${target.name}`

  if (containingPackage(path) === target.name || isPublicEntry(target.path)) return undefined
  const failure = entryFailure(path, target)

  return failure === undefined
    ? undefined
    : `${path}: cross-package import ${JSON.stringify(specifier)} ${failure}`
}

export const analyzePublicPackageImports = (
  files: readonly SourceFile[],
  packageNames: readonly string[],
): readonly string[] => {
  const packages = new Set(packageNames)

  const failures = files.flatMap((file) => {
    const path = normalizePath(file.path)

    return extractModuleImports(file).flatMap(({ specifier }) => {
      const failure = importFailure(path, specifier, packages)

      return failure === undefined ? [] : [failure]
    })
  })

  return [...new Set(failures)].toSorted()
}

/**
 * The runtime is the composition root of the whole product: it assembles framework, ERP, and
 * extension modules, so it belongs to no layer (ADR-0091).
 */
const layerOf = (path: string) =>
  path.startsWith("erp/runtime/")
    ? undefined
    : path.startsWith("framework/")
      ? "framework"
      : path.startsWith("erp/")
        ? "erp"
        : path.startsWith("extensions/")
          ? "extensions"
          : undefined

const forbiddenLayers: ReadonlyMap<string, readonly string[]> = new Map([
  ["framework", ["erp", "extensions"]],
  ["erp", ["extensions"]],
])

/** Written by hand, a name of an extension in the runtime would keep that extension from being removed (ADR-0309). */
const namesExtension = (path: string, target: string) =>
  path.startsWith("erp/runtime/") &&
  !/\.(?:gen|test)\.ts$/.test(path) &&
  layerOf(target) === "extensions"

export const analyzeLayerImports = (files: readonly SourceFile[]): readonly string[] => {
  const failures: string[] = []

  for (const file of files) {
    const path = normalizePath(file.path)
    const forbidden = forbiddenLayers.get(layerOf(path) ?? "") ?? []

    for (const { specifier } of extractModuleImports(file)) {
      const target = resolveLocal(path, specifier)
      const targetLayer = target === undefined ? undefined : layerOf(normalizePath(target))

      if (targetLayer !== undefined && forbidden.includes(targetLayer)) {
        failures.push(`${path}: ${layerOf(path)} must not import ${targetLayer}: ${specifier}`)
      }

      if (target !== undefined && namesExtension(path, normalizePath(target))) {
        failures.push(`${path}: only a generated file may import an extension: ${specifier}`)
      }
    }
  }

  return [...new Set(failures)].toSorted()
}

const rendererSpecifier =
  /^(?:@kobalte\/|@ui-sdk\/|@pandacss\/|@dnd-kit\/|@vgpu\/|vgpu(?:\/|$)|typegpu(?:\/|$)|three(?:\/|$)|pixi\.js(?:\/|$)|echarts(?:\/|$)|chart\.js(?:\/|$)|styled-system(?:\/|$)|tailwindcss(?:\/|$)|@tailwindcss\/|tailwind-variants(?:\/|$)|cn(?:\/|$))/

const uiApplicationPath = /^apps\/web\/src\/(?:features|app|routes|domains)\//
const uiSharedApplicationPath = /^apps\/web\/src\/shared\/(?:api|contracts\/generated)\//
const forbiddenUiBarrelPath = /^apps\/web\/src\/ui\/(?:index|recipes\/index)\.tsx?$/

/** Portable code without a backend in it: the browser and a server run the same files (ADR-0235). */
const sharedWithBrowser =
  /^framework\/(?:foundation\/document-template\/mod\.ts|platform\/document-engine\/(?:mod\.ts|engine\.wasm\.gz))$/

const isFrontendSource = (path: string) => {
  const normalized = normalizePath(path)

  return (
    normalized.startsWith("apps/web/src/") &&
    !normalized.startsWith("apps/web/src/experiments/solid-effect/") &&
    !/(?:^|\/)(?:__tests__|__fixtures__)\//.test(normalized) &&
    !/\.config\.[cm]?[jt]sx?$/.test(normalized) &&
    !/\.(?:test|spec)\.[jt]sx?$/.test(normalized)
  )
}

const rendererPath = /^(?:apps\/web\/src\/ui\/generated|vendor)\//
const ownedCodePath = /^(?:framework|erp|extensions)\//

const uiImportProblem = (target: string) =>
  [uiApplicationPath, uiSharedApplicationPath, ownedCodePath].some((path) => path.test(target))
    ? `shared UI cannot import application or domain-specific modules: ${target}`
    : undefined

const modulePrivatePath = /^(?:framework\/modules|erp\/modules|extensions)\/[^/]+\/(?!mod\.tsx?$)/

const backendPath = /^(?:framework\/platform|erp\/runtime|db|tooling)\//
const publicBackendPath = /^(?:framework\/(?:modules|foundation)|erp\/modules|extensions)\//

const applicationImportProblem = (target: string, typeOnly: boolean) => {
  if (sharedWithBrowser.test(target)) return undefined

  if (modulePrivatePath.test(target)) {
    return `frontend imports must use the public module entry point: ${target}`
  }

  if (backendPath.test(target)) return `frontend cannot import backend implementation: ${target}`

  return !typeOnly && publicBackendPath.test(target)
    ? `production frontend cannot runtime import backend ${target}`
    : undefined
}

const frontendImportProblem = (
  inUi: boolean,
  { specifier, typeOnly }: ModuleImport,
  target: string,
) => {
  if (forbiddenUiBarrelPath.test(target)) {
    return `import a specific tumaata UI module instead of a UI barrel: ${target}`
  }

  if (inUi) return uiImportProblem(target)

  return rendererSpecifier.test(specifier) || rendererPath.test(target)
    ? "renderer and styling dependencies must stay under apps/web/src/ui"
    : applicationImportProblem(target, typeOnly)
}

const analyzeFrontendSource = (file: SourceFile): readonly string[] => {
  const path = normalizePath(file.path)
  const inUi = path.startsWith("apps/web/src/ui/")

  return extractModuleImports(file).flatMap((found) => {
    const target = resolveLocal(path, found.specifier) ?? ""
    const problem = frontendImportProblem(inUi, found, target)

    return problem === undefined ? [] : [`${path}: ${problem}`]
  })
}

export const analyzeFrontend = (file: SourceFile): readonly string[] =>
  isFrontendSource(file.path) ? analyzeFrontendSource(file) : []

const providerSpecifiers = [
  /^@ai-sdk(?:\/|$)/,
  /^@anthropic-ai(?:\/|$)/,
  /^@google\/generative-ai(?:\/|$)/,
  /^@mistralai(?:\/|$)/,
  /^@cohere-ai(?:\/|$)/,
  /^@langchain(?:\/|$)/,
  /^langchain(?:\/|$)/,
  /^openai(?:\/|$)/,
  /^anthropic(?:\/|$)/,
  /^ollama(?:\/|$)/,
  /^groq-sdk(?:\/|$)/,
  /^effect\/ai(?:\/|$)/,
] as const

const privateSpecifier =
  /(?:^|\/)(?:db\/schema|migrations?|repositories?|repository|tables?|table|postgres)(?:\/|\.|$)/i

const privatePackageSource = /^@tumaata\/[^/]+\/src\//
const databaseSpecifier = /^(?:drizzle-orm|postgres|@effect\/sql-pg)(?:\/|$)/
const directMutationObject = new Set(["db", "database", "tx", "transaction", "store", "repository"])

const directMutationMethod = new Set([
  "insert",
  "update",
  "delete",
  "execute",
  "query",
  "save",
  "write",
  "create",
])

const isProviderImport = (specifier: string) =>
  providerSpecifiers.some((pattern) => pattern.test(specifier))

const isPersistenceBoundary = (path: string) =>
  path === "framework/modules/integrations/src/reliability-store.ts" ||
  path === "framework/modules/integrations/src/governance-store.ts" ||
  path === "framework/modules/integrations/src/application-deliveries-store.ts"

const isAiSurface = (path: string) =>
  path.startsWith("framework/modules/integrations/") ||
  /(?:^|\/)(?:ai|agent|agents|recommendation|recommendations)(?:\/|[-_.]|$)/i.test(path)

const isPrivateSpecifier = (specifier: string) =>
  privateSpecifier.test(specifier) ||
  privatePackageSource.test(specifier) ||
  databaseSpecifier.test(specifier)

const hasDirectMutation = (source: string, path: string) => {
  const file = ts.parseSource(path, source)
  let found = false

  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      directMutationObject.has(node.expression.expression.text) &&
      directMutationMethod.has(node.expression.name.text)
    )
      found = true

    if (!found) node.forEachChild(visit)
  }

  visit(file)

  return found
}

export const analyzeAiBoundary = (files: readonly SourceFile[]): readonly string[] => {
  const failures: string[] = []

  for (const file of files) {
    const path = normalizePath(file.path)
    const specifiers = extractModuleSpecifiers(file)
    const providerImports = specifiers.filter(isProviderImport)
    const approved = path.startsWith("framework/modules/integrations/")

    if (isPersistenceBoundary(path)) {
      failures.push(
        ...providerImports.map(
          (specifier) =>
            `${path}: persistence adapter cannot import provider SDK ${JSON.stringify(specifier)}`,
        ),
      )
      continue
    }

    const aiSurface = isAiSurface(path) || providerImports.length > 0

    if (!approved && providerImports.length > 0) {
      failures.push(
        ...providerImports.map(
          (specifier) =>
            `${path}: model/provider import ${JSON.stringify(
              specifier,
            )} must stay under framework/modules/integrations/`,
        ),
      )
    }

    if (!aiSurface) continue

    failures.push(
      ...specifiers
        .filter(isPrivateSpecifier)
        .map(
          (specifier) =>
            `${path}: AI/provider code cannot import private persistence ${JSON.stringify(specifier)}`,
        ),
    )

    if (hasDirectMutation(file.source, path)) {
      failures.push(`${path}: AI/provider code cannot issue direct business-fact mutations`)
    }
  }

  return [...new Set(failures)].toSorted()
}

export const checkArchitecture = async (): Promise<readonly string[]> => {
  const files = (
    await Promise.all(sourceRoots.map((root) => collectSourceFiles(root, [".ts", ".tsx"])))
  ).flat()

  const packageNames: string[] = []

  for (const root of packageRoots) {
    const entries = await readdir(root, { withFileTypes: true }).catch((cause: unknown) => {
      if (hasErrnoCode(cause, "ENOENT")) return []
      throw cause
    })

    for (const entry of entries) {
      if (!entry.isDirectory()) continue

      try {
        if ((await stat(`${root}/${entry.name}/mod.ts`)).isFile())
          packageNames.push(`${root}/${entry.name}`)
      } catch (cause) {
        if (!hasErrnoCode(cause, "ENOENT")) throw cause
      }
    }
  }

  return [
    ...analyzePublicPackageImports(files, packageNames),
    ...analyzeLayerImports(files),
    ...files.filter(({ path }) => isFrontendSource(path)).flatMap(analyzeFrontend),
    ...analyzeAiBoundary(files),
  ].toSorted()
}

if (isMain(import.meta.url)) {
  const failures = await checkArchitecture()

  if (failures.length > 0) {
    console.error(failures.join("\n"))
    process.exit(1)
  }

  console.log("architecture boundaries valid")
}
