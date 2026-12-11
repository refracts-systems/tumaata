import type * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { Principal } from "../../auth/mod.ts"
import {
  AuthorizationService,
  type CapabilityType,
  scopedCommand,
} from "../../authorization/mod.ts"
import { PrintLayoutPoints, PrintLayoutService, PrintLayoutSettings } from "./contract.ts"
import { PrintLayoutDocumentTypeNotReleased } from "./errors.ts"

const Uuid = Schema.String.check(Schema.isUUID())
const Scoped = { principal: Principal, tenantId: Uuid, legalEntityId: Uuid }

export const OwnerGetLayoutInput = Schema.Struct(Scoped)

export const OwnerSaveLayoutInput = Schema.Struct({
  ...Scoped,
  expectedVersion: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  settings: PrintLayoutSettings,
})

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

    return {
      /** What the document type releases and its active layout, or null when it has none. */
      getLayout: Effect.fn("OwnerPrintLayout.getLayout")(function* (
        input: Schema.Codec.Encoded<typeof OwnerGetLayoutInput>,
      ) {
        const decoded = yield* authorized(OwnerGetLayoutInput, options.read)(input)
        yield* options.legalEntityExists(decoded.principal, decoded.tenantId, decoded.legalEntityId)
        const released = points.released(documentType)

        if (released === undefined) {
          return yield* Effect.fail(
            new PrintLayoutDocumentTypeNotReleased({ tenantId: decoded.tenantId, documentType }),
          )
        }

        const active = yield* layouts.activeLayout({
          tenantId: decoded.tenantId,
          legalEntityId: decoded.legalEntityId,
          documentType,
        })

        return { released, active }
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
          expectedVersion: decoded.expectedVersion,
          settings: yield* Schema.encodeEffect(PrintLayoutSettings)(decoded.settings),
          createdBy: decoded.principal.userAccountId,
        })
      }),
      /** The active version of a legal entity's layout, read when a document is issued. */
      activeVersionId: Effect.fn("OwnerPrintLayout.activeVersionId")(function* (
        tenantId: string,
        legalEntityId: string,
      ) {
        const active = yield* layouts.activeLayout({ tenantId, legalEntityId, documentType })

        return active?.id ?? null
      }),
      /** A recorded version, for printing the document that recorded it. */
      layoutVersion: Effect.fn("OwnerPrintLayout.layoutVersion")(function* (
        input: Schema.Codec.Encoded<typeof OwnerLayoutVersionInput>,
      ) {
        const decoded = yield* authorized(OwnerLayoutVersionInput, options.read)(input)

        return yield* layouts.layoutVersion({
          tenantId: decoded.tenantId,
          versionId: decoded.versionId,
        })
      }),
    }
  })
