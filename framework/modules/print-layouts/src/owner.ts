import type * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { Principal } from "../../auth/mod.ts"
import {
  AuthorizationService,
  type CapabilityType,
  legalEntityCommand,
  reachingCommand,
  scopedCommand,
} from "../../authorization/mod.ts"
import {
  PrintLayoutName,
  PrintLayoutPoints,
  PrintLayoutRule,
  PrintLayoutService,
  PrintLayoutSettings,
  type ResolveLayoutInput,
} from "./contract.ts"
import { PrintLayoutDocumentTypeNotReleased } from "./errors.ts"

const Uuid = Schema.String.check(Schema.isUUID())
const Scoped = { principal: Principal, tenantId: Uuid, legalEntityId: Uuid }

export const OwnerGetLayoutInput = Schema.Struct(Scoped)

export const OwnerSaveLayoutInput = Schema.Struct({
  ...Scoped,
  layoutId: Schema.optionalKey(Uuid),
  expectedVersion: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  settings: PrintLayoutSettings,
})

export const OwnerCreateLayoutInput = Schema.Struct({
  ...Scoped,
  name: PrintLayoutName,
  rule: PrintLayoutRule,
  settings: PrintLayoutSettings,
})

export const OwnerUpdateLayoutInput = Schema.Struct({
  ...Scoped,
  layoutId: Uuid,
  name: PrintLayoutName,
  rule: Schema.optionalKey(PrintLayoutRule),
})

export const OwnerRemoveLayoutInput = Schema.Struct({ ...Scoped, layoutId: Uuid })

export const OwnerLayoutVersionInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  versionId: Uuid,
})

export interface OwnerPrintLayoutOptions<E> {
  /** The document type the owner released, for example `billing.customer_invoice`. */
  readonly documentType: string
  /** Gates saving a layout version (deny by default). */
  readonly configure: CapabilityType
  /** Gates reading layouts: the owner's own read capability for the document. */
  readonly read: CapabilityType
  /** Fails with the owner's error when the legal entity does not exist for the principal. */
  readonly legalEntityExists: (
    principal: Principal,
    tenantId: string,
    legalEntityId: string,
  ) => Effect.Effect<unknown, E>
  /**
   * Fails with the owner's error when the customer of a rule does not exist for the principal. Only
   * an owner that releases the rule needs it.
   */
  readonly partyExists?: (
    principal: Principal,
    tenantId: string,
    partyId: string,
  ) => Effect.Effect<unknown, E>
  /** The same for the group of a rule. */
  readonly customerGroupExists?: (
    principal: Principal,
    tenantId: string,
    customerGroupId: string,
  ) => Effect.Effect<unknown, E>
}

export type OwnerPrintLayout<E> = Effect.Success<ReturnType<typeof makeOwnerPrintLayout<E>>>

/**
 * The layer of one released document type's print layout operations, built from the owner's
 * options, as `ownerCustomFieldsLayer` does for custom fields.
 */
export const ownerPrintLayoutLayer = <E, R>(
  tag: Context.Service<OwnerPrintLayout<E>, OwnerPrintLayout<E>>,
  options: Effect.Effect<OwnerPrintLayoutOptions<E>, never, R>,
) => Layer.effect(tag, Effect.flatMap(options, makeOwnerPrintLayout<E>))

/**
 * The print layout operations of one released document type: the owner's authorization and legal
 * entity check wrapped around the framework's layout versions (ADR-0173).
 */
const makeOwnerPrintLayout = <E>(options: OwnerPrintLayoutOptions<E>) =>
  Effect.gen(function* () {
    const authorization = yield* AuthorizationService
    const layouts = yield* PrintLayoutService
    const points = yield* PrintLayoutPoints
    const authorized = scopedCommand(authorization)
    const documentType = options.documentType

    const checkRule = (
      principal: Principal,
      tenantId: string,
      rule: PrintLayoutRule | undefined,
    ): Effect.Effect<unknown, E> => {
      if (rule?.kind === "customer") {
        return options.partyExists?.(principal, tenantId, rule.partyId) ?? Effect.void
      }

      return rule?.kind === "customer_group"
        ? (options.customerGroupExists?.(principal, tenantId, rule.customerGroupId) ?? Effect.void)
        : Effect.void
    }

    return {
      /** What the document type releases, its layouts, and the active version of the default. */
      getLayout: Effect.fn("OwnerPrintLayout.getLayout")(function* (
        input: Schema.Codec.Encoded<typeof OwnerGetLayoutInput>,
      ) {
        const decoded = yield* legalEntityCommand(authorization)(OwnerGetLayoutInput, options.read)(
          input,
        )

        yield* options.legalEntityExists(decoded.principal, decoded.tenantId, decoded.legalEntityId)
        const released = points.released(documentType)

        if (released === undefined) {
          return yield* Effect.fail(
            new PrintLayoutDocumentTypeNotReleased({ tenantId: decoded.tenantId, documentType }),
          )
        }

        const named = yield* layouts.listLayouts({
          tenantId: decoded.tenantId,
          legalEntityId: decoded.legalEntityId,
          documentType,
        })

        return { released, active: named[0]?.active ?? null, layouts: named }
      }),
      /** A second layout with the one rule that selects it (ADR-0175). */
      createLayout: Effect.fn("OwnerPrintLayout.createLayout")(function* (
        input: Schema.Codec.Encoded<typeof OwnerCreateLayoutInput>,
      ) {
        const decoded = yield* authorized(OwnerCreateLayoutInput, options.configure)(input)
        const { principal, tenantId, legalEntityId, name, rule } = decoded
        yield* options.legalEntityExists(principal, tenantId, legalEntityId)
        yield* checkRule(principal, tenantId, rule)

        return yield* layouts.createLayout({
          tenantId,
          legalEntityId,
          documentType,
          name,
          rule,
          settings: yield* Schema.encodeEffect(PrintLayoutSettings)(decoded.settings),
          createdBy: principal.userAccountId,
        })
      }),
      /** The name of a layout, and its rule unless it is the default. */
      updateLayout: Effect.fn("OwnerPrintLayout.updateLayout")(function* (
        input: Schema.Codec.Encoded<typeof OwnerUpdateLayoutInput>,
      ) {
        const decoded = yield* authorized(OwnerUpdateLayoutInput, options.configure)(input)
        const { principal, ...change } = decoded
        yield* options.legalEntityExists(principal, change.tenantId, change.legalEntityId)
        yield* checkRule(principal, change.tenantId, change.rule)

        return yield* layouts.updateLayout({ ...change, documentType })
      }),
      /** Documents issued with a removed layout keep printing with it. */
      removeLayout: Effect.fn("OwnerPrintLayout.removeLayout")(function* (
        input: Schema.Codec.Encoded<typeof OwnerRemoveLayoutInput>,
      ) {
        const decoded = yield* authorized(OwnerRemoveLayoutInput, options.configure)(input)
        const { principal, ...target } = decoded
        yield* options.legalEntityExists(principal, target.tenantId, target.legalEntityId)
        yield* layouts.removeLayout({ ...target, documentType })
      }),
      saveLayout: Effect.fn("OwnerPrintLayout.saveLayout")(function* (
        input: Schema.Codec.Encoded<typeof OwnerSaveLayoutInput>,
      ) {
        const decoded = yield* authorized(OwnerSaveLayoutInput, options.configure)(input)
        yield* options.legalEntityExists(decoded.principal, decoded.tenantId, decoded.legalEntityId)

        return yield* layouts.saveLayout({
          tenantId: decoded.tenantId,
          legalEntityId: decoded.legalEntityId,
          documentType,
          ...(decoded.layoutId === undefined ? undefined : { layoutId: decoded.layoutId }),
          expectedVersion: decoded.expectedVersion,
          settings: yield* Schema.encodeEffect(PrintLayoutSettings)(decoded.settings),
          createdBy: decoded.principal.userAccountId,
        })
      }),
      /** The version a document records when it is issued to this party. */
      resolvedVersionId: Effect.fn("OwnerPrintLayout.resolvedVersionId")(function* (
        document: Omit<Schema.Schema.Type<typeof ResolveLayoutInput>, "documentType">,
      ) {
        const resolved = yield* layouts.resolveLayout({ ...document, documentType })

        return resolved?.id ?? null
      }),
      /** The version for printing an issued document with a layout the person chose. */
      chosenVersion: (document: {
        readonly tenantId: string
        readonly legalEntityId: string
        readonly layoutId: string
        readonly issuedAt: string
      }) => layouts.chosenVersion({ ...document, documentType }),
      /** A recorded version, for printing the document that recorded it. */
      layoutVersion: Effect.fn("OwnerPrintLayout.layoutVersion")(function* (
        input: Schema.Codec.Encoded<typeof OwnerLayoutVersionInput>,
      ) {
        const { decoded, require } = yield* reachingCommand(authorization)(
          OwnerLayoutVersionInput,
          options.read,
        )(input)

        const version = yield* layouts.layoutVersion({
          tenantId: decoded.tenantId,
          versionId: decoded.versionId,
        })

        if (version !== null) yield* require(version.legalEntityId)

        return version
      }),
    }
  })
