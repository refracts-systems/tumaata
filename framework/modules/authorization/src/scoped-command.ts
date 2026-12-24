import { type AnyColumn, inArray } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import type { Principal } from "../../auth/mod.ts"
import type { AuthorizationService, Capability } from "./contract.ts"
import { AuthorizationDenied } from "./errors.ts"

type Scoped = {
  readonly principal: Schema.Schema.Type<typeof Principal>
  readonly tenantId: string
}

/**
 * Decodes a tenant-scoped command and authorizes one capability for its principal before the
 * owner acts on it: the paved road for "decode, authorize, then mutate or read". Only a tenant-wide
 * grant is accepted.
 */
export const scopedCommand =
  (authorization: AuthorizationService) =>
  <T extends Scoped>(schema: Schema.Decoder<T>, capability: Capability) =>
  (input: Schema.Codec.Encoded<typeof schema>) =>
    Schema.decodeUnknownEffect(schema)(input).pipe(
      Effect.tap(({ principal, tenantId }) =>
        authorization.authorize({ principal, tenantId, capability }),
      ),
    )

/**
 * The same for a read or a command that names one legal entity: a grant for that entity is accepted
 * too (ADR-0187). A change to a stored record checks the record's own entity instead.
 */
export const legalEntityCommand =
  (authorization: AuthorizationService) =>
  <T extends Scoped & { readonly legalEntityId: string }>(
    schema: Schema.Decoder<T>,
    capability: Capability,
  ) =>
  (input: Schema.Codec.Encoded<typeof schema>) =>
    Schema.decodeUnknownEffect(schema)(input).pipe(
      Effect.tap(({ principal, tenantId, legalEntityId }) =>
        authorization.authorize({ principal, tenantId, capability, legalEntityId }),
      ),
    )

/**
 * The same when the input names no legal entity (ADR-0187). The owner filters a list with `within`
 * inside its query, and calls `require` with the stored legal entity of the record it reads or
 * changes; a record without one needs a tenant-wide grant.
 */
export const reachingCommand =
  (authorization: AuthorizationService) =>
  <T extends Scoped>(schema: Schema.Decoder<T>, capability: Capability) =>
  (input: Schema.Codec.Encoded<typeof schema>) =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(schema)(input)
      const { principal, tenantId } = decoded
      const reach = yield* authorization.legalEntityReach({ principal, tenantId, capability })

      return {
        decoded,
        wholeTenant: reach === "tenant",
        within: (legalEntityId: AnyColumn) =>
          reach === "tenant" ? undefined : inArray(legalEntityId, [...reach]),
        require: (legalEntityId: string | null) =>
          reach === "tenant" || (legalEntityId !== null && reach.includes(legalEntityId))
            ? Effect.void
            : Effect.fail(new AuthorizationDenied({ tenantId, capability })),
      }
    })
