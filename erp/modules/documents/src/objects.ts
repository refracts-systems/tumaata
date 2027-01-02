import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import type { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { ObjectType } from "../../../../framework/modules/module/mod.ts"
import type { CommonFailure, ObjectOrigin, RelatedObject } from "./contract.ts"

/** What another module may show of a thing it owns. A null field is unknown or does not exist. */
export interface ObjectEntry {
  readonly id: string
  readonly number: string | null
  /** What a person wrote to name it, such as the title of a ticket. */
  readonly name: string | null
  readonly state: string
  readonly legalEntityId: string | null
  /** The other side, whose name Party gives to a caller who may read it. */
  readonly partyId: string | null
  readonly date: string | null
  /** Where it comes from, when an outside application keeps it. */
  readonly origin?: ObjectOrigin
}

export type ObjectScope = {
  readonly principal: Schema.Schema.Type<typeof Principal>
  readonly tenantId: string
}

type Read<A> = Effect.Effect<ReadonlyArray<A>, CommonFailure>

/**
 * One kind of thing of a module above Documents, under its name of ADR-0313 (ADR-0314). The owner
 * checks the rights of the caller in each read: it leaves out what the caller may not see, or refuses
 * with `AuthorizationDenied`. What somebody sees only because it is their own is not for an application that
 * acts for them, whose principal has an `applicationId` (ADR-0316). Every answer has at most `limit` entries, the newest first.
 */
export interface ObjectSource {
  readonly type: string
  /** The ones with these ids; an id that is absent is missing for the caller. */
  readonly find: (scope: ObjectScope, ids: ReadonlyArray<string>) => Read<ObjectEntry>
  /** By the words of a search box, in one legal entity. Without it the kind is not searched. */
  readonly search?: (
    scope: ObjectScope & { readonly legalEntityId: string },
    asked: { readonly text: string; readonly limit: number },
  ) => Read<ObjectEntry>
  /** The ones that point at one of these documents. Without it the kind never shows beside a chain. */
  readonly about?: (
    scope: ObjectScope,
    asked: { readonly documentIds: ReadonlyArray<string>; readonly limit: number },
  ) => Read<ObjectEntry & { readonly documentId: string }>
}

/** What modules above Documents show; each adds its own with `contributeObjects`. */
export const ObjectSources = Context.Service<ReadonlyArray<ObjectSource>>("tumaata/ObjectSources")

/** Adds the kinds of one owner to those that the Layers under it contribute. */
export const contributeObjects = <E, R>(
  sources: Effect.Effect<ReadonlyArray<ObjectSource>, E, R>,
) =>
  Layer.effect(
    ObjectSources,
    Effect.gen(function* () {
      const others = yield* ObjectSources

      return [...others, ...(yield* sources)]
    }),
  )

/** The bottom of the pile: nobody contributes. */
export const NoObjectSourcesLive = Layer.succeed(ObjectSources, [])

/** Every kind of thing in the installed product, which the composition root collects (ADR-0313). */
export const ObjectTypes = Context.Service<ReadonlyArray<ObjectType>>("tumaata/ObjectTypes")

/** One kind, as an application or a screen learns it: its name, its words, and who may read it. */
export const ObjectKind = Schema.Struct({
  type: Schema.String,
  words: Schema.Struct({ id: Schema.String, en: Schema.String }),
  read: Schema.String,
})

/** The most things of one kind beside one chain. */
export const maxRelatedPerKind = 20

/** What points at these documents. A kind that refuses the caller is left out. */
export const relatedTo = Effect.fn("DocumentsService.related")(function* (
  sources: ReadonlyArray<ObjectSource>,
  scope: ObjectScope,
  documentIds: ReadonlyArray<string>,
) {
  const answers = yield* Effect.forEach(
    sources,
    ({ type, about }) =>
      about === undefined
        ? Effect.succeed([])
        : about(scope, { documentIds, limit: maxRelatedPerKind + 1 }).pipe(
            Effect.map((entries) =>
              entries.map(
                ({ documentId, id, number, name, state, date, origin = null }): RelatedObject => ({
                  about: documentId,
                  type,
                  id,
                  number,
                  name,
                  state,
                  date,
                  origin,
                }),
              ),
            ),
            Effect.catchTag("AuthorizationDenied", () => Effect.succeed([])),
          ),
    { concurrency: 4 },
  )

  return {
    related: answers.flatMap((found) => found.slice(0, maxRelatedPerKind)),
    moreRelated: answers.some((found) => found.length > maxRelatedPerKind),
  }
})
