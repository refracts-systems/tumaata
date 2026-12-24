import * as Effect from "effect/Effect"

import { SelfGrantForbidden } from "./errors.ts"

/**
 * Lets a direct grant to oneself through only while nobody else could make it (ADR-0185).
 * `administrators` are the active members who may grant capabilities.
 */
export const requireSoleAdministrator = (
  { tenantId, userAccountId }: { readonly tenantId: string; readonly userAccountId: string },
  administrators: ReadonlyArray<string>,
) =>
  administrators.some((administrator) => administrator !== userAccountId)
    ? Effect.fail(new SelfGrantForbidden({ tenantId }))
    : Effect.void
