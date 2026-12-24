import * as Effect from "effect/Effect"

import { daysBetween } from "../../../framework/foundation/mod.ts"
import { PaymentPromiseService } from "../../modules/communication/mod.ts"
import {
  brokenPromiseSeverity,
  contributeSituations,
  type Finding,
} from "../../modules/situations/mod.ts"

/** Tells who took a promise to pay that its day passed and the invoices are still open (ADR-0212). */
export const PaymentPromiseSituationSourceLive = contributeSituations(
  Effect.map(PaymentPromiseService, (promises) => [
    {
      type: "payment_promise_broken",
      read: ({ principal, tenantId, legalEntityId }, at) => {
        const asOf = at.toISOString().slice(0, 10)

        return Effect.map(
          promises.listBroken({ principal, tenantId, legalEntityId, asOf }),
          (broken) =>
            new Map(
              broken.map(({ holdId, promisedFor, setBy }): [string, Finding] => [
                holdId,
                {
                  subjectType: "communication.reminder_hold",
                  severity: brokenPromiseSeverity(daysBetween(promisedFor, asOf)),
                  tell: [setBy],
                },
              ]),
            ),
        )
      },
    },
  ]),
)
