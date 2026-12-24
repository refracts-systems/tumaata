import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import type { Principal } from "../../auth/mod.ts"
import type { AuthorizationService, Capability } from "./contract.ts"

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
 * The same for a read that asks for one legal entity: a grant for that entity is accepted too
 * (ADR-0187). A change to a stored record checks the record's own entity instead.
 */
export const legalEntityRead =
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
