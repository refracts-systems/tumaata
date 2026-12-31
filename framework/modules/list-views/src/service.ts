import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { ListNotFound } from "./errors.ts"
import { type ListViewOwner, makeOwnerListViews, type OwnerListViews } from "./owner.ts"

/** The views of every list that an installed module declares, by the name of the list. */
export interface ListViewService {
  readonly of: (list: string) => Effect.Effect<OwnerListViews, ListNotFound>
}

export const ListViewService = Context.Service<ListViewService>("tumaata/ListViewService")

/** Built from the declarations of the installed modules, so a new list needs no route of its own. */
export const listViewsLayer = <R>(
  owners: Effect.Effect<ReadonlyArray<ReadonlyArray<ListViewOwner>>, never, R>,
) =>
  Layer.effect(
    ListViewService,
    Effect.gen(function* () {
      const byList = new Map<string, OwnerListViews>()

      for (const owner of (yield* owners).flat()) {
        if (byList.has(owner.list)) {
          return yield* Effect.die(new Error(`Two modules declare the list ${owner.list}`))
        }

        byList.set(owner.list, yield* makeOwnerListViews(owner))
      }

      return {
        of: (list) => {
          const views = byList.get(list)

          return views === undefined
            ? Effect.fail(new ListNotFound({ list }))
            : Effect.succeed(views)
        },
      } satisfies ListViewService
    }),
  )
