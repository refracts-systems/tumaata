import * as Effect from "effect/Effect"

import { contributeMemberWork } from "../../../framework/modules/authorization/mod.ts"
import { MembershipManagerService } from "../../../framework/modules/identity/mod.ts"

/** The members who name a person as their manager; Identity cannot import Authorization. */
export const ManagedMemberWorkLive = contributeMemberWork(
  Effect.map(MembershipManagerService, ({ managersIn }) => [
    {
      kind: "identity.managed_member",
      count: ({ tenantId, userAccountId }) =>
        Effect.map(
          managersIn(tenantId),
          (managers) =>
            [...managers.values()].filter((manager) => manager === userAccountId).length,
        ),
    },
  ]),
)
