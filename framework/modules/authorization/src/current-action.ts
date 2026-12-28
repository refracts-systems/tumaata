import * as Context from "effect/Context"

/** The request that somebody made, as far as a record of their actions needs it. */
export type Action = {
  /** The same for everything that one request does. */
  readonly requestId: string
  readonly method: string
  readonly path: string
}

/** The request being answered now; null outside one, such as in a worker. */
export const CurrentAction = Context.Reference<Action | null>("tumaata/CurrentAction", {
  defaultValue: () => null,
})
