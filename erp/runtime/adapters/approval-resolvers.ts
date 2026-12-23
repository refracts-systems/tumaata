import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { ApprovalResolvers } from "../../../framework/modules/approvals/mod.ts"
import { MembershipManagerService } from "../../../framework/modules/identity/mod.ts"

/** The resolvers a policy step may name (ADR-0174). */
export const ApprovalResolversLive = Layer.effect(
  ApprovalResolvers,
  Effect.map(MembershipManagerService, (managers) => [
    {
      /** The requester's own manager; it does not climb to the manager's manager. */
      name: "direct_manager",
      resolve: ({ tenantId, requestedBy }) =>
        managers
          .managerOf({ tenantId, userAccountId: requestedBy })
          .pipe(Effect.map((managerId) => (managerId === null ? [] : [managerId]))),
    },
  ]),
)
