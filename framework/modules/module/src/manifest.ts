import {
  checkTemplate,
  type DocumentContract,
  type FormFrame,
  type FormTemplate,
  type LocalizedText,
} from "../../../foundation/document-template/mod.ts"
import type { ActionCatalogEntry, EventCatalogEntry } from "./catalog.ts"
import { productVersion } from "./product-version.ts"

/**
 * A module's declared footprint (ADR-0094). It references the module's own capability object and
 * released action and event catalogs instead of restating them; the registry and the architecture
 * test check it against the repository.
 */
export interface ModuleManifest {
  readonly name: string
  readonly layer: "erp" | "extensions"
  /** Other `erp/` or `extensions/` modules whose public entry points this module imports. */
  readonly dependsOn: ReadonlyArray<string>
  /** PostgreSQL schemas this module owns, matching `db/ownership.toml`. */
  readonly schemas: ReadonlyArray<string>
  readonly capabilities: Readonly<Record<string, string>>
  /** What the module keeps that others point at by name (ADR-0313). */
  readonly objects?: ReadonlyArray<ObjectType>
  /** Released actions and events: the module's public, versioned contracts. */
  readonly actions: ReadonlyArray<ActionCatalogEntry>
  readonly events: ReadonlyArray<EventCatalogEntry>
  /** Ids of events released by a dependency that this module consumes. */
  readonly consumes: ReadonlyArray<string>
  /** HttpApi group names that expose this module. */
  readonly http: ReadonlyArray<string>
  /** Web route paths that render this module's workspace. */
  readonly pages: ReadonlyArray<string>
  /** Extension points this module releases on its own documents (ADR-0094, ADR-0109, ADR-0173, ADR-0176, ADR-0235). */
  readonly extensionPoints?: ReadonlyArray<ExtensionPoint>
  /** Changes to existing work that a company turns on when it is ready (ADR-0308). */
  readonly features?: ReadonlyArray<Feature>
  /** Only for an extension that is not released with tumaata: its own version, and where it fits. */
  readonly release?: ExtensionRelease
  /** Only for an extension: what it adds to lists that the core keeps (ADR-0310). */
  readonly adds?: ExtensionAdditions
}

/**
 * A kind of thing that the module keeps and that others point at: in a situation, an event, a list, a
 * number series, or the source of an entry. Everywhere it has this one name (ADR-0313).
 */
export interface ObjectType {
  /** `<module>.<name>`, for example `sales.order`. Outside applications depend on it, so it stays. */
  readonly type: string
  /** What a person calls one of them. */
  readonly words: { readonly id: string; readonly en: string }
  /** The capability, of the same module, that lets someone read them. */
  readonly read: string
}

/** Written into the core by `pnpm run tumaata gen`, so that the core names no extension by hand. */
export interface ExtensionAdditions {
  /**
   * How far a grant of a capability can be limited, for those that are not for the whole tenant only.
   * List one when its checks name that place (ADR-0187, ADR-0199).
   */
  readonly capabilityLimits?: Readonly<Record<string, ReadonlyArray<"legal_entity" | "warehouse">>>
  /**
   * What of its own, besides reading, an administrator may give to an outside application (ADR-0317). Such a
   * change records something from outside, or makes what a person still works on: none pays, posts, moves
   * stock, or approves.
   */
  readonly applicationChanges?: ReadonlyArray<string>
  /** Roles that a tenant can copy. */
  readonly roles?: ReadonlyArray<ProposedRole>
  /** What it adds to a role that the core proposes, from a version of that role on. */
  readonly roleCapabilities?: ReadonlyArray<{
    readonly role: string
    readonly version: number
    readonly capabilities: ReadonlyArray<string>
  }>
  /** Kinds of situations that it detects (ADR-0202). */
  readonly situations?: ReadonlyArray<SituationKind>
}

export type ProposedRole = {
  readonly key: string
  /** The narrowest place that a grant of it can be limited to. */
  readonly scope: "tenant" | "legal_entity" | "warehouse"
  /** The capabilities that came with each version, the first version first. */
  readonly versions: ReadonlyArray<ReadonlyArray<string>>
}

export type SituationKind = {
  readonly type: string
  /** Whether it belongs to one legal entity or to the whole tenant. */
  readonly scope: "legal_entity" | "tenant"
  readonly flow: string
  /** The one step that a person is offered (ADR-0178), or null while there is no screen for it. */
  readonly nextStep: {
    readonly targetType: string
    readonly readCapability: string
    readonly messageCode: string
  } | null
  /** Its name in every language of the interface, and what it means (ADR-0180). */
  readonly words: LocalizedText & { readonly definition: string }
}

/** A change that comes turned off. Its id, `<module>.<name>`, is never used again for something else. */
export interface Feature {
  readonly id: string
  readonly title: LocalizedText
  /** What is different at work once it is on, for the person who decides. */
  readonly change: LocalizedText
  /** A company that starts on this day or later never knew the old way, so it has the feature on. */
  readonly deliveredOn: string
  /** From this day it is on for everybody and can no longer be turned off. */
  readonly onForAllFrom: string
}

/** The versions of tumaata that an extension was tested with: `from` included, `before` not. */
export interface ExtensionRelease {
  readonly version: string
  readonly tumaata: { readonly from: string; readonly before: string }
}

export type ExtensionPoint =
  | CustomFieldsPoint
  | DocumentTemplatePoint
  | PrintLayoutPoint
  | ReferencePoint

/** A document type, owned by the module, that custom fields may name (ADR-0176). */
export interface ReferencePoint {
  readonly kind: "reference"
  /** `<module>.<document>`, for example `party.party`. */
  readonly documentType: string
}

/** A document type, owned by the module, whose printed form a tenant may design (ADR-0235). */
export interface DocumentTemplatePoint {
  readonly kind: "document-template"
  /** `<module>.<document>`, for example `billing.customer_invoice`. */
  readonly documentType: string
  /** The fields a template may use, with invented documents to design against. */
  readonly contract: DocumentContract
  /** Where the document's fields stand in a simple form (ADR-0237). */
  readonly frame: FormFrame
  /** Templates a new one can start from. */
  readonly starters: ReadonlyArray<{
    readonly name: LocalizedText
    readonly template: FormTemplate
  }>
  /** The module's own capabilities: reading the document, and designing and publishing its form. */
  readonly read: string
  readonly design: string
  readonly publish: string
}

/** A document type, owned by the module, that accepts tenant-defined custom fields. */
export interface CustomFieldsPoint {
  readonly kind: "custom-fields"
  /** `<module>.<document>`, for example `sales.customer`. */
  readonly documentType: string
}

/**
 * A document type, owned by the module, whose printed form accepts a tenant's print layout
 * (ADR-0173). A layout may show only the optional fields and line columns listed here.
 */
export interface PrintLayoutPoint {
  readonly kind: "print-layout"
  /** `<module>.<document>`, for example `billing.customer_invoice`. */
  readonly documentType: string
  readonly fields: ReadonlyArray<string>
  /** At least one; a layout chooses which appear and in what order. */
  readonly columns: ReadonlyArray<string>
  /** What may select a layout other than the default, from facts the owner records (ADR-0175). */
  readonly rules: ReadonlyArray<"customer" | "customer_group" | "party_language" | "when_printing">
}

export const defineModule = <const Manifest extends ModuleManifest>(manifest: Manifest): Manifest =>
  manifest

const modulePrefix = (name: string) => `${name}.`

const findCycle = (modules: ReadonlyMap<string, ModuleManifest>): readonly string[] | undefined => {
  const state = new Map<string, "visiting" | "done">()

  const visit = (name: string, path: readonly string[]): readonly string[] | undefined => {
    if (state.get(name) === "done") return undefined

    if (state.get(name) === "visiting") return [...path.slice(path.indexOf(name)), name]
    state.set(name, "visiting")

    for (const dependency of modules.get(name)?.dependsOn ?? []) {
      if (!modules.has(dependency)) continue
      const cycle = visit(dependency, [...path, name])

      if (cycle !== undefined) return cycle
    }

    state.set(name, "done")

    return undefined
  }

  for (const name of modules.keys()) {
    const cycle = visit(name, [])

    if (cycle !== undefined) return cycle
  }

  return undefined
}

type Modules = ReadonlyMap<string, ModuleManifest>

const nameFailures = (manifests: ReadonlyArray<ModuleManifest>) => {
  const seen = new Set<string>()

  return manifests.flatMap(({ name }) => {
    const failures = /^[a-z][a-z0-9_]*$/.test(name)
      ? []
      : [`module name ${JSON.stringify(name)} must match [a-z][a-z0-9_]*`]

    if (seen.has(name)) failures.push(`module ${name} is registered twice`)
    seen.add(name)

    return failures
  })
}

const dependencyFailures = ({ name, dependsOn }: ModuleManifest, modules: Modules) =>
  dependsOn.flatMap((dependency) =>
    dependency === name
      ? [`${name} depends on itself`]
      : modules.has(dependency)
        ? []
        : [`${name} depends on unknown module ${dependency}`],
  )

const namespaceFailures = ({ name, capabilities, actions, events }: ModuleManifest) => {
  const prefix = modulePrefix(name)
  const declared = new Set(Object.values(capabilities))

  return [
    ...declared
      .values()
      .filter((capability) => !capability.startsWith(prefix))
      .map((capability) => `${name} capability ${capability} must start with ${prefix}`),
    ...[...actions, ...events]
      .values()
      .filter((entry) => entry.owningDomain !== name || !entry.id.startsWith(prefix))
      .map((entry) => `${name} releases ${entry.id} owned by ${entry.owningDomain}`),
    ...actions
      .filter((action) => !declared.has(action.requiredCapability))
      .map(
        (action) =>
          `${name} action ${action.id} requires undeclared capability ${action.requiredCapability}`,
      ),
  ]
}

/** The rules for the objects of one owner, of which the framework's modules have no manifest. */
export const objectFailures = (
  name: string,
  objects: ReadonlyArray<ObjectType>,
  declared: ReadonlySet<string>,
) =>
  objects.flatMap(({ type, words, read }, index) => [
    ...(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/.test(type) && type.startsWith(modulePrefix(name))
      ? []
      : [`${name} object ${JSON.stringify(type)} must look like ${name}.some_name`]),
    ...(objects.findIndex((other) => other.type === type) < index
      ? [`${name} declares object ${type} twice`]
      : []),
    ...(words.id.trim() === "" || words.en.trim() === ""
      ? [`${name} object ${type} needs a word in Indonesian and in English`]
      : []),
    ...(declared.has(read) ? [] : [`${name} object ${type} is read with undeclared ${read}`]),
  ])

const optionName = /^[a-z][a-z0-9_]{0,39}$/

const printLayoutFailures = (name: string, point: PrintLayoutPoint) => {
  const options = [...point.fields, ...point.columns]

  return [
    ...(point.columns.length === 0
      ? [`${name} releases print-layout for ${point.documentType} without a column`]
      : []),
    ...options.flatMap((option) =>
      optionName.test(option)
        ? []
        : [`${name} print-layout option ${JSON.stringify(option)} is not a valid name`],
    ),
    ...(new Set(options).size === options.length
      ? []
      : [`${name} releases print-layout for ${point.documentType} with a repeated option`]),
  ]
}

const extensionPointFailures = (manifest: ModuleManifest) => {
  const { name, extensionPoints = [] } = manifest
  const seen = new Set<string>()

  return extensionPoints.flatMap((point) => {
    const key = `${point.kind} ${point.documentType}`
    const repeated = seen.has(key)
    seen.add(key)

    return [
      ...(point.documentType.startsWith(modulePrefix(name))
        ? []
        : [`${name} releases ${point.kind} for ${point.documentType}, which it does not own`]),
      ...(repeated ? [`${name} releases ${key} twice`] : []),
      ...(point.kind === "print-layout" ? printLayoutFailures(name, point) : []),
      ...(point.kind === "document-template" ? templateFailures(manifest, point) : []),
    ]
  })
}

const templateFailures = (
  { name, capabilities }: ModuleManifest,
  { documentType, contract, starters, ...gates }: DocumentTemplatePoint,
) => {
  const declared = new Set(Object.values(capabilities))

  return [
    ...(contract.type === documentType
      ? []
      : [`${name} releases templates for ${documentType} with the fields of ${contract.type}`]),
    ...(starters.length === 0
      ? [`${name} releases templates for ${documentType} without one to start from`]
      : []),
    ...[gates.read, gates.design, gates.publish].flatMap((capability) =>
      declared.has(capability)
        ? []
        : [`${name} gates templates for ${documentType} with undeclared ${capability}`],
    ),
    ...starters.flatMap((starter) =>
      checkTemplate(contract, starter.template, new Set()).map(
        (problem) =>
          `${name} template ${JSON.stringify(starter.name.id)} for ${documentType}: ` +
          `${problem.kind} ${problem.node} ${problem.detail}`,
      ),
    ),
  ]
}

const isDay = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  new Date(`${value}T00:00:00Z`).toJSON()?.slice(0, 10) === value

const featureFailures = ({ name, features = [] }: ModuleManifest) => {
  const seen = new Set<string>()

  return features.flatMap(({ id, deliveredOn, onForAllFrom }) => {
    const repeated = seen.has(id)
    seen.add(id)

    return [
      ...(id.startsWith(modulePrefix(name)) && /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/.test(id)
        ? []
        : [`${name} feature ${JSON.stringify(id)} must look like ${name}.some_name`]),
      ...(repeated ? [`${name} declares feature ${id} twice`] : []),
      ...(isDay(deliveredOn) && isDay(onForAllFrom) && deliveredOn < onForAllFrom
        ? []
        : [`${name} feature ${id} must be delivered on a day before it is on for all`]),
    ]
  })
}

const versionParts = (text: string) =>
  /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(text) ? text.split(".").map(Number) : undefined

const isBefore = (left: ReadonlyArray<number>, right: ReadonlyArray<number>) => {
  const index = left.findIndex((part, position) => part !== right[position])

  return index !== -1 && left[index]! < right[index]!
}

const covers = ({ from, before }: ExtensionRelease["tumaata"], product: string) => {
  const [first, end, current] = [from, before, product].map(versionParts)

  if (first === undefined || end === undefined || current === undefined || !isBefore(first, end)) {
    return undefined
  }

  return !isBefore(current, first) && isBefore(current, end)
}

const releaseFailures = ({ name, layer, release }: ModuleManifest, product: string) => {
  if (release === undefined) return []

  if (layer !== "extensions") return [`${name} is part of tumaata and has no version of its own`]

  const { version, tumaata } = release
  const fits = versionParts(version) === undefined ? undefined : covers(tumaata, product)

  if (fits === undefined) {
    return [`${name} must name its version and the versions of tumaata it fits, such as 1.2.0`]
  }

  const range = `${tumaata.from} up to, but not including, ${tumaata.before}`

  return fits ? [] : [`${name} ${version} fits tumaata ${range}; this is ${product}`]
}

const snakeName = /^[a-z][a-z0-9_]*$/

/** What an extension that is not released with tumaata adds carries its name, so that two never collide. */
const additionFailures = ({ name, layer, capabilities, release, adds }: ModuleManifest) => {
  if (adds === undefined) return []

  if (layer !== "extensions") return [`${name} is part of the core and adds to its lists there`]

  const declared = new Set(Object.values(capabilities))
  const prefix = release === undefined ? "" : `${name}_`

  const names = [
    ...(adds.roles ?? []).map(({ key }) => key),
    ...(adds.situations ?? []).map(({ type }) => type),
  ]

  return [
    ...Object.entries(adds.capabilityLimits ?? {}).flatMap(([capability, limits]) => [
      ...(declared.has(capability) ? [] : [`${name} limits undeclared capability ${capability}`]),
      ...(limits.includes("warehouse") && !limits.includes("legal_entity")
        ? [`${name} limits ${capability} to a warehouse but not to its legal entity`]
        : []),
    ]),
    ...(adds.applicationChanges ?? []).flatMap((capability) =>
      declared.has(capability)
        ? []
        : [`${name} offers undeclared capability ${capability} to applications`],
    ),
    ...names.flatMap((added) =>
      snakeName.test(added) && added.startsWith(prefix)
        ? []
        : [`${name} adds ${JSON.stringify(added)}, which must look like ${name}_some_name`],
    ),
  ]
}

const consumptionFailures = ({ name, dependsOn, consumes }: ModuleManifest, modules: Modules) =>
  consumes
    .filter(
      (eventId) =>
        !dependsOn.some((dependency) =>
          modules.get(dependency)?.events.some((event) => event.id === eventId),
        ),
    )
    .map((eventId) => `${name} consumes ${eventId}, which no declared dependency releases`)

const claimKinds = {
  schema: (manifest: ModuleManifest) => manifest.schemas,
  capability: (manifest: ModuleManifest) => Object.values(manifest.capabilities),
  http: (manifest: ModuleManifest) => manifest.http,
  page: (manifest: ModuleManifest) => manifest.pages,
  role: (manifest: ModuleManifest) => (manifest.adds?.roles ?? []).map(({ key }) => key),
  situation: (manifest: ModuleManifest) =>
    (manifest.adds?.situations ?? []).map(({ type }) => type),
} as const

/** Schemas, capabilities, HTTP groups, pages, roles, and kinds of situations each have exactly one owning module. */
const ownershipFailures = (manifests: ReadonlyArray<ModuleManifest>) =>
  Object.entries(claimKinds).flatMap(([kind, values]) => {
    const owners = new Map<string, string>()

    return manifests.flatMap((manifest) =>
      values(manifest).flatMap((value) => {
        const existing = owners.get(value)
        owners.set(value, manifest.name)

        return existing !== undefined && existing !== manifest.name
          ? [`${kind} ${value} is declared by both ${existing} and ${manifest.name}`]
          : []
      }),
    )
  })

/** Returns every rule violation in an installed module set; an empty list means it is valid. */
export const validateModuleRegistry = (
  manifests: ReadonlyArray<ModuleManifest>,
  product: string = productVersion,
): readonly string[] => {
  const modules: Modules = new Map(manifests.map((manifest) => [manifest.name, manifest]))
  const cycle = findCycle(modules)

  return [
    ...nameFailures(manifests),
    ...manifests.flatMap((manifest) => [
      ...dependencyFailures(manifest, modules),
      ...namespaceFailures(manifest),
      ...objectFailures(
        manifest.name,
        manifest.objects ?? [],
        new Set(Object.values(manifest.capabilities)),
      ),
      ...extensionPointFailures(manifest),
      ...consumptionFailures(manifest, modules),
      ...featureFailures(manifest),
      ...releaseFailures(manifest, product),
      ...additionFailures(manifest),
    ]),
    ...ownershipFailures(manifests),
    ...(cycle === undefined ? [] : [`module dependency cycle: ${cycle.join(" -> ")}`]),
  ]
}
