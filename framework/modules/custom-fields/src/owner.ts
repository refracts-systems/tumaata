import type * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { Principal } from "../../auth/mod.ts"
import {
  AuthorizationService,
  type CapabilityType,
  reachingCommand,
  scopedCommand,
} from "../../authorization/mod.ts"
import {
  ChangeOptionsPayload,
  CustomFieldFilters,
  CustomFieldKey,
  CustomFieldReferences,
  type CustomFieldScope,
  CustomFieldService,
  CustomFieldValues,
  DefineFieldPayload,
  type ReferencedDocument,
  type ReferenceLabel,
  type ReferenceLabels,
} from "./contract.ts"
import { CustomFieldNotDefined } from "./errors.ts"
import { customFieldsJsonSchema } from "./json-schema.ts"
import { referencedIds } from "./values.ts"

const Uuid = Schema.String.check(Schema.isUUID())
const Scoped = { principal: Principal, tenantId: Uuid }

/** The most candidates a picker gets; more text finds the others. */
const maxCandidates = 20

export const OwnerDefineFieldInput = Schema.Struct({ ...Scoped, ...DefineFieldPayload.fields })

export const OwnerChangeOptionsInput = Schema.Struct({
  ...Scoped,
  key: CustomFieldKey,
  ...ChangeOptionsPayload.fields,
})

export const OwnerCandidatesInput = Schema.Struct({
  ...Scoped,
  documentId: Uuid,
  key: CustomFieldKey,
  search: Schema.String.check(Schema.isMaxLength(200)),
})

export const OwnerListFieldsInput = Schema.Struct(Scoped)

export const OwnerDocumentInput = Schema.Struct({ ...Scoped, documentId: Uuid })

export const OwnerFilterInput = Schema.Struct({
  ...Scoped,
  filters: CustomFieldFilters,
})

export const OwnerSetValuesInput = Schema.Struct({
  ...Scoped,
  documentId: Uuid,
  values: CustomFieldValues,
})

export interface OwnerCustomFieldsOptions<E> {
  /** The document type the owner released, for example `sales.customer`. */
  readonly documentType: string
  /** Gates changing the definitions (deny by default). */
  readonly configure: CapabilityType
  /** Gates reading definitions and values: the owner's own read capability. */
  readonly read: CapabilityType
  /** Gates writing values: the owner's own write capability. */
  readonly write: CapabilityType
  /** The document's scope; fails with the owner's not-found error when it does not exist. */
  readonly scopeOf: (tenantId: string, documentId: string) => Effect.Effect<CustomFieldScope, E>
}

export type OwnerCustomFields<E> = Effect.Success<ReturnType<typeof makeOwnerCustomFields<E>>>

/**
 * The layer of one released document type's custom field operations, built from the owner's options.
 * The owner's service tag carries the operations; the options effect brings the owner's own
 * requirements, such as its database, to the composition root.
 */
export const ownerCustomFieldsLayer = <E, R>(
  tag: Context.Service<OwnerCustomFields<E>, OwnerCustomFields<E>>,
  options: Effect.Effect<OwnerCustomFieldsOptions<E>, never, R>,
) => Layer.effect(tag, Effect.flatMap(options, makeOwnerCustomFields<E>))

/**
 * The custom field operations of one released document type: the owner's authorization and
 * existence check wrapped around the framework's definitions and values (ADR-0109).
 */
const makeOwnerCustomFields = <E>(options: OwnerCustomFieldsOptions<E>) =>
  Effect.gen(function* () {
    const authorization = yield* AuthorizationService
    const fields = yield* CustomFieldService
    const references = yield* CustomFieldReferences
    const authorized = scopedCommand(authorization)
    const reaching = reachingCommand(authorization)
    const documentType = options.documentType

    /** A document is read and changed by a grant for its own legal entity too (ADR-0187). */
    const onDocument =
      <
        T extends {
          readonly principal: Principal
          readonly tenantId: string
          readonly documentId: string
        },
      >(
        schema: Schema.Decoder<T>,
        capability: CapabilityType,
      ) =>
      (input: Schema.Codec.Encoded<typeof schema>) =>
        Effect.gen(function* () {
          const { decoded, require } = yield* reaching(schema, capability)(input)
          const scope = yield* options.scopeOf(decoded.tenantId, decoded.documentId)
          yield* require(scope.legalEntityId)

          return { decoded, scope }
        })

    /** The definitions are the tenant's; whoever reads some of the documents reads them. */
    const definitionsRead = (input: Schema.Codec.Encoded<typeof OwnerListFieldsInput>) =>
      reaching(OwnerListFieldsInput, options.read)(input).pipe(Effect.map(({ decoded }) => decoded))

    const mayRead = (principal: Principal, tenantId: string, capability: CapabilityType) =>
      authorization.authorize({ principal, tenantId, capability }).pipe(
        Effect.as(true),
        Effect.catchTag("AuthorizationDenied", () => Effect.succeed(false)),
      )

    /** The labels of ids of one target, or only that they are set when the caller may not see them. */
    const labelsOf = Effect.fnUntraced(function* (
      caller: { readonly principal: Principal; readonly tenantId: string },
      documentType: string,
      ids: ReadonlyArray<string>,
      scope: CustomFieldScope,
    ) {
      const target = references.target(documentType)

      const visible =
        target !== undefined && (yield* mayRead(caller.principal, caller.tenantId, target.read))

      const found: ReadonlyArray<ReferencedDocument> = visible
        ? yield* target.resolve(caller.tenantId, ids, scope)
        : []

      return new Map(found.map((document) => [document.id, document]))
    })

    return {
      changeOptions: Effect.fn("OwnerCustomFields.changeOptions")(function* (
        input: Schema.Codec.Encoded<typeof OwnerChangeOptionsInput>,
      ) {
        const { principal: _principal, ...decoded } = yield* authorized(
          OwnerChangeOptionsInput,
          options.configure,
        )(input)

        return yield* fields.changeOptions({ ...decoded, documentType })
      }),
      /** The labels of the documents the reference fields name, with one read per target. */
      getReferences: Effect.fn("OwnerCustomFields.getReferences")(function* (
        input: Schema.Codec.Encoded<typeof OwnerDocumentInput>,
      ) {
        const { decoded, scope } = yield* onDocument(OwnerDocumentInput, options.read)(input)
        const { tenantId, documentId } = decoded
        const definitions = yield* fields.listFields({ tenantId, documentType })
        const values = yield* fields.getValues({ tenantId, documentType, documentId })

        const named = definitions.flatMap(({ key, referenceTarget }) => {
          const ids = referencedIds(values[key])

          return referenceTarget === null || ids.length === 0 ? [] : [{ key, referenceTarget, ids }]
        })

        const known = new Map<string, ReferencedDocument>()

        for (const target of new Set(named.map(({ referenceTarget }) => referenceTarget))) {
          const ids = named.flatMap((field) => (field.referenceTarget === target ? field.ids : []))

          for (const [id, document] of yield* labelsOf(decoded, target, [...new Set(ids)], scope)) {
            known.set(`${target}/${id}`, document)
          }
        }

        const labels: Record<string, ReadonlyArray<ReferenceLabel>> = {}

        for (const { key, referenceTarget, ids } of named) {
          labels[key] = ids.map((id) => {
            const document = known.get(`${referenceTarget}/${id}`)

            return { id, label: document?.label ?? null, active: document?.active ?? null }
          })
        }

        return labels satisfies ReferenceLabels
      }),
      /** Active documents a reference field of this document may name. */
      searchCandidates: Effect.fn("OwnerCustomFields.searchCandidates")(function* (
        input: Schema.Codec.Encoded<typeof OwnerCandidatesInput>,
      ) {
        const { decoded, scope } = yield* onDocument(OwnerCandidatesInput, options.read)(input)
        const { principal, tenantId, key } = decoded
        const definitions = yield* fields.listFields({ tenantId, documentType })
        const field = definitions.find((definition) => definition.key === key)
        const target = references.target(field?.referenceTarget ?? "")

        if (target === undefined) {
          return yield* Effect.fail(new CustomFieldNotDefined({ tenantId, documentType, key }))
        }

        yield* authorization.authorize({ principal, tenantId, capability: target.read })

        return yield* target.search(tenantId, decoded.search, scope, maxCandidates)
      }),
      defineField: Effect.fn("OwnerCustomFields.defineField")(function* (
        input: Schema.Codec.Encoded<typeof OwnerDefineFieldInput>,
      ) {
        const { principal: _principal, ...decoded } = yield* authorized(
          OwnerDefineFieldInput,
          options.configure,
        )(input)

        return yield* fields.defineField({ ...decoded, documentType })
      }),
      listFields: Effect.fn("OwnerCustomFields.listFields")(function* (
        input: Schema.Codec.Encoded<typeof OwnerListFieldsInput>,
      ) {
        const decoded = yield* definitionsRead(input)

        return yield* fields.listFields({ tenantId: decoded.tenantId, documentType })
      }),
      /** The same fields as a JSON Schema document, for agents and generated forms. */
      describeFields: Effect.fn("OwnerCustomFields.describeFields")(function* (
        input: Schema.Codec.Encoded<typeof OwnerListFieldsInput>,
      ) {
        const { tenantId } = yield* definitionsRead(input)

        return customFieldsJsonSchema(
          documentType,
          yield* fields.listFields({ tenantId, documentType }),
        )
      }),
      /** For the person who changes the fields: it counts over the whole tenant. */
      countUsage: Effect.fn("OwnerCustomFields.countUsage")(function* (
        input: Schema.Codec.Encoded<typeof OwnerListFieldsInput>,
      ) {
        const { tenantId } = yield* authorized(OwnerListFieldsInput, options.configure)(input)

        return yield* fields.countUsage({ tenantId, documentType })
      }),
      /** The ids of the documents an owner's list narrows to. */
      filterDocuments: Effect.fn("OwnerCustomFields.filterDocuments")(function* (
        input: Schema.Codec.Encoded<typeof OwnerFilterInput>,
      ) {
        const decoded = yield* authorized(OwnerFilterInput, options.read)(input)
        const { tenantId, filters } = decoded

        return yield* fields.filterDocuments({ tenantId, documentType, filters })
      }),
      getValues: Effect.fn("OwnerCustomFields.getValues")(function* (
        input: Schema.Codec.Encoded<typeof OwnerDocumentInput>,
      ) {
        const { decoded } = yield* onDocument(OwnerDocumentInput, options.read)(input)

        return yield* fields.getValues({
          tenantId: decoded.tenantId,
          documentType,
          documentId: decoded.documentId,
        })
      }),
      setValues: Effect.fn("OwnerCustomFields.setValues")(function* (
        input: Schema.Codec.Encoded<typeof OwnerSetValuesInput>,
      ) {
        const { decoded, scope } = yield* onDocument(OwnerSetValuesInput, options.write)(input)

        return yield* fields.setValues({
          tenantId: decoded.tenantId,
          documentType,
          documentId: decoded.documentId,
          values: decoded.values,
          scope,
        })
      }),
    }
  })
