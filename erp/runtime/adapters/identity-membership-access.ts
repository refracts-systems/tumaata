import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import {
  AuthorizationDenied,
  AuthorizationService,
} from "../../../framework/modules/authorization/mod.ts"
import {
  IdentityAuthorizationDenied,
  IdentityMembershipAccess,
} from "../../../framework/modules/identity/mod.ts"

export const IdentityMembershipAccessLive = Layer.effect(
  IdentityMembershipAccess,
  Effect.map(AuthorizationService, (authorization) => ({
    authorize: (input) =>
      authorization.authorize(input).pipe(
        Effect.mapError((error) =>
          error instanceof AuthorizationDenied
            ? new IdentityAuthorizationDenied({
                tenantId: error.tenantId,
                capability: error.capability,
              })
            : error,
        ),
      ),
    isActiveMember: ({ tenantId, userAccountId }) =>
      authorization
        .listMembers({ tenantId, status: "active", userAccountIds: [userAccountId] })
        .pipe(Effect.map((members) => members.length > 0)),
  })),
)
