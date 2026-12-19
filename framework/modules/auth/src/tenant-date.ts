import * as Effect from "effect/Effect"

import { calendarDateIn } from "../../../foundation/mod.ts"
import { TenantTimeZoneUnknown } from "./errors.ts"

/** The tenant's calendar date at `epochMillis` in its default time zone. */
export const tenantDate = (
  tenant: { readonly id: string; readonly timezone: string },
  epochMillis: number,
) => {
  const date = calendarDateIn(tenant.timezone, epochMillis)

  return date === undefined
    ? Effect.fail(new TenantTimeZoneUnknown({ tenantId: tenant.id, timezone: tenant.timezone }))
    : Effect.succeed(date)
}
