import * as Layer from "effect/Layer"

import type { DatabaseService } from "../../framework/foundation/mod.ts"
import { type ApprovalSubject, ApprovalSubjects } from "../../framework/modules/approvals/mod.ts"
import {
  type AuthorizationService,
  type CapabilityType,
  RuleReaders,
} from "../../framework/modules/authorization/mod.ts"
import type { NumberingService } from "../../framework/modules/numbering/mod.ts"
import { NoObjectSourcesLive, type ObjectSource } from "../modules/documents/mod.ts"
import type { ProductCategories } from "../modules/product/mod.ts"
import {
  NoSituationSourcesLive,
  type SituationSource,
  type WorkingCalendar,
} from "../modules/situations/mod.ts"
import { ErpExtensions } from "./extensions.gen.ts"

type SituationSources = ReadonlyArray<SituationSource>

/** Lists that an extension adds to, on top of what is under it. */
type ContributedLists = SituationSources | ReadonlyArray<ObjectSource>

/** What a contribution may use: it is built before the modules that ask for it. */
type ContributionRequirements =
  | DatabaseService
  | AuthorizationService
  | NumberingService
  | ProductCategories
  | WorkingCalendar

/** What `extensions/<name>/runtime.ts` exports as `<Name>Runtime` (ADR-0309). */
interface ExtensionRuntime {
  /** A Layer with its own services; `extensions.gen.ts` keeps the exact type. */
  readonly services: object
  /** Answers to what core modules ask of whoever is installed, such as situation sources, kinds of things, and stock checks. */
  readonly contributions?: Layer.Layer<never, never, ContributionRequirements | ContributedLists>
  readonly approvalSubjects?: ReadonlyArray<ApprovalSubject>
  readonly ruleReaders?: RuleReaders
  /** What the situations worker needs, so that it can read the sources of this extension. */
  readonly situationsWorker?: ReadonlyArray<CapabilityType>
}

const installed: ReadonlyArray<ExtensionRuntime> = ErpExtensions

/** Each extension on top of the ones before it, so that two may add to the same list. */
export const ExtensionContributionsLive = installed.reduce<
  Layer.Layer<ContributedLists, never, ContributionRequirements>
>(
  (below, { contributions }) =>
    contributions === undefined ? below : contributions.pipe(Layer.provideMerge(below)),
  Layer.merge(NoSituationSourcesLive, NoObjectSourcesLive),
)

export const approvalSubjectsOf = (core: ReadonlyArray<ApprovalSubject>) =>
  Layer.succeed(ApprovalSubjects, [
    ...core,
    ...installed.flatMap(({ approvalSubjects = [] }) => approvalSubjects),
  ])

export const ruleReadersOf = (core: RuleReaders) =>
  Layer.succeed(
    RuleReaders,
    Object.fromEntries(
      [core, ...installed.map(({ ruleReaders = {} }) => ruleReaders)].flatMap((readers) =>
        Object.entries(readers),
      ),
    ),
  )

export const extensionSituationsCapabilities = installed.flatMap(
  ({ situationsWorker = [] }) => situationsWorker,
)
