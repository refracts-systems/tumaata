import { and, asc, eq, gte, inArray, isNull, lte, or } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { PublishedHours, type ServiceHours } from "../../../erp/modules/situations/mod.ts"
import { calendarDateIn, type DatabaseService } from "../../../framework/foundation/mod.ts"
import { serviceAgreements, serviceAgreementTargets } from "../db/schema.ts"
import type { ServiceTarget } from "./contract.ts"

export const decodeAgreedHours = Schema.decodeUnknownEffect(Schema.NullOr(PublishedHours))

/** The promises of agreements, by agreement. */
export const targetsOf = Effect.fnUntraced(function* (
  database: DatabaseService,
  tenantId: string,
  agreementIds: ReadonlyArray<string>,
) {
  if (agreementIds.length === 0) return new Map<string, ReadonlyArray<ServiceTarget>>()

  const rows = yield* database.query(
    (db) =>
      db
        .select({
          agreementId: serviceAgreementTargets.agreementId,
          category: serviceAgreementTargets.category,
          priority: serviceAgreementTargets.priority,
          firstResponseMinutes: serviceAgreementTargets.firstResponseMinutes,
          resolutionMinutes: serviceAgreementTargets.resolutionMinutes,
        })
        .from(serviceAgreementTargets)
        .where(
          and(
            eq(serviceAgreementTargets.tenantId, tenantId),
            inArray(serviceAgreementTargets.agreementId, [...agreementIds]),
          ),
        )
        .orderBy(asc(serviceAgreementTargets.priority), asc(serviceAgreementTargets.category)),
    "helpdesk.agreement.targets",
  )

  return new Map(
    [...Map.groupBy(rows, ({ agreementId }) => agreementId)].map(
      ([agreementId, found]): [string, ReadonlyArray<ServiceTarget>] => [
        agreementId,
        found.map(({ agreementId: _agreementId, ...target }) => target),
      ],
    ),
  )
})

/**
 * What the agreement of a ticket's customer says on the day the clock starts, in the time zone of the
 * legal entity: its hours, and its target for the category and priority or for the priority.
 */
export const agreedPromise = Effect.fnUntraced(function* (
  database: DatabaseService,
  ticket: {
    readonly tenantId: string
    readonly legalEntityId: string
    readonly customerId: string | null
    readonly category: string
    readonly priority: ServiceTarget["priority"]
  },
  entityHours: ServiceHours,
  at: Date,
) {
  const { tenantId, legalEntityId, customerId, category, priority } = ticket

  if (customerId === null) return undefined

  const day = calendarDateIn(entityHours.timeZone, at.getTime())!

  const [agreement] = yield* database.query(
    (db) =>
      db
        .select()
        .from(serviceAgreements)
        .where(
          and(
            eq(serviceAgreements.tenantId, tenantId),
            eq(serviceAgreements.legalEntityId, legalEntityId),
            eq(serviceAgreements.customerId, customerId),
            lte(serviceAgreements.startsOn, day),
            or(isNull(serviceAgreements.endsOn), gte(serviceAgreements.endsOn, day)),
          ),
        ),
    "helpdesk.agreement.in_force",
  )

  if (agreement === undefined) return undefined

  const targets = (yield* targetsOf(database, tenantId, [agreement.id])).get(agreement.id) ?? []
  const promised = targets.filter((target) => target.priority === priority)

  const target =
    promised.find((one) => one.category === category) ??
    promised.find((one) => one.category === null)

  if (target === undefined) return undefined

  const own = yield* decodeAgreedHours(agreement.hours)

  // Hours of its own stand as they were signed: a day off of the company does not shorten them.
  const hours = own === null ? entityHours : { version: null, ...own }

  return { agreementId: agreement.id, target, hours }
})
