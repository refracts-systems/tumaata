import * as Effect from "effect/Effect"

import { SalesCapabilities, SalesDocumentService } from "../../modules/sales/mod.ts"
import {
  contributeSituations,
  deliveryDifferenceSeverity,
  type Finding,
  returnSeverity,
  type SituationScope,
} from "../../modules/situations/mod.ts"

const DAY = 86_400_000

const daysSince = (date: string, at: Date) => Math.floor((at.getTime() - Date.parse(date)) / DAY)

const nextOf = {
  decision: SalesCapabilities.customerReturnRequest,
  goods: SalesCapabilities.customerReturnReceive,
} as const

const makeSalesSituations = Effect.map(SalesDocumentService, (sales) => {
  const openWork = ({ principal, tenantId, legalEntityId }: SituationScope<string>) =>
    sales.listOpenReturnWork({ principal, tenantId, legalEntityId })

  return [
    {
      type: "delivery_difference" as const,
      read: (scope: SituationScope<string>, at: Date) =>
        Effect.map(
          openWork(scope),
          ({ differences }) =>
            new Map(
              differences.map(({ deliveryId, receivedOn }): [string, Finding] => [
                deliveryId,
                {
                  subjectType: "sales.delivery",
                  severity: deliveryDifferenceSeverity(daysSince(receivedOn, at)),
                  notify: SalesCapabilities.customerReturnRequest,
                },
              ]),
            ),
        ),
    },
    {
      type: "return_waiting" as const,
      read: (scope: SituationScope<string>, at: Date) =>
        Effect.map(
          openWork(scope),
          ({ returns }) =>
            new Map(
              returns.flatMap((open): ReadonlyArray<[string, Finding]> => {
                const severity = returnSeverity(open.waitsFor, daysSince(open.requestedOn, at))

                return severity === undefined
                  ? []
                  : [
                      [
                        open.returnId,
                        {
                          subjectType: "sales.customer_return",
                          severity,
                          notify: nextOf[open.waitsFor],
                        },
                      ],
                    ]
              }),
            ),
        ),
    },
  ]
})

/** Units that a customer missed and nobody decided on, and returns that wait too long (ADR-0211). */
export const SalesSituationSourcesLive = contributeSituations(makeSalesSituations)
