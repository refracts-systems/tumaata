import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { MemberManagers } from "../../../framework/modules/authorization/mod.ts"
import { MembershipManagerService } from "../../../framework/modules/identity/mod.ts"

/** Tells an access review who manages each member, from Identity's manager links (ADR-0199). */
export const MemberManagersLive = Layer.effect(
  MemberManagers,
  Effect.map(MembershipManagerService, ({ managersIn }) => ({ managersIn })),
)
