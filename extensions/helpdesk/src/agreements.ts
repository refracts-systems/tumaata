import { and, desc, eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import type { WorkingCalendar } from "../../../erp/modules/situations/mod.ts"
import {
  addDays,
  type DatabaseService,
  instantIn,
  isDatabaseConstraint,
  uuidv7,
} from "../../../framework/foundation/mod.ts"
import {
  type AuthorizationServiceContract,
  legalEntityCommand,
} from "../../../framework/modules/authorization/mod.ts"
import type { ReferenceTarget } from "../../../framework/modules/custom-fields/mod.ts"
import { serviceAgreements, serviceAgreementTargets } from "../db/schema.ts"
import {
  EndAgreementInput,
  ListAgreementsInput,
  type ServiceAgreement,
  type ServiceAgreements,
  ServiceReportInput,
  type ServiceReportLine,
  SignAgreementInput,
} from "./agreement-contract.ts"
import { decodeAgreedHours, targetsOf } from "./agreed-promise.ts"
import { HelpdeskCapabilities } from "./capabilities.ts"
import { endedClocks } from "./clocks.ts"
import {
  ServiceAgreementNotFound,
  ServiceAgreementOverlaps,
  ServiceAgreementPeriodInvalid,
  TicketCustomerRefused,
} from "./errors.ts"

type Row = typeof serviceAgreements.$inferSelect

/** The database keeps both or neither. */
export const allowanceOf = ({
  allowanceMinutes,
  allowancePer,
}: Pick<Row, "allowanceMinutes" | "allowancePer">) =>
  allowanceMinutes === null || allowancePer === null
    ? null
    : { minutes: allowanceMinutes, per: allowancePer }

/** Refuses a customer that has no active relationship with the legal entity. */
export const requireCustomer = Effect.fnUntraced(function* (
  customers: ReferenceTarget,
  { tenantId, legalEntityId }: { readonly tenantId: string; readonly legalEntityId: string },
  customerId: string,
) {
  const [customer] = yield* customers.resolve(tenantId, [customerId], { legalEntityId })

  if (customer?.active !== true) {
    return yield* Effect.fail(new TicketCustomerRefused({ tenantId, customerId }))
  }
})

/** Counts the ended clocks of each metric and priority, the most urgent first. */
export const summarizeService = (
  clocks: ReadonlyArray<{
    readonly metric: ServiceReportLine["metric"]
    readonly priority: ServiceReportLine["priority"]
    readonly promised: boolean
    readonly breached: boolean
  }>,
): ReadonlyArray<ServiceReportLine> =>
  (["critical", "high", "normal", "low"] as const).flatMap((priority) =>
    (["first_response", "resolution"] as const).flatMap((metric) => {
      const ended = clocks.filter((one) => one.priority === priority && one.metric === metric)
      const promised = ended.filter((one) => one.promised)
      const breached = promised.filter((one) => one.breached).length

      return ended.length === 0
        ? []
        : [
            {
              metric,
              priority,
              promised: promised.length,
              kept: promised.length - breached,
              breached,
              unpromised: ended.length - promised.length,
            },
          ]
    }),
  )

export const makeServiceAgreements = (
  database: DatabaseService,
  authorization: AuthorizationServiceContract,
  calendar: WorkingCalendar,
  customers: ReferenceTarget,
) => {
  const inLegalEntity = legalEntityCommand(authorization)

  const describe = Effect.fnUntraced(function* (tenantId: string, rows: ReadonlyArray<Row>) {
    const targets = yield* targetsOf(
      database,
      tenantId,
      rows.map(({ id }) => id),
    )

    return yield* Effect.forEach(rows, (row) =>
      decodeAgreedHours(row.hours).pipe(
        Effect.map((hours): ServiceAgreement => ({
          id: row.id,
          legalEntityId: row.legalEntityId,
          customerId: row.customerId,
          reference: row.reference,
          startsOn: row.startsOn,
          endsOn: row.endsOn,
          hours,
          targets: targets.get(row.id) ?? [],
          allowance: allowanceOf(row),
          signedBy: row.signedBy,
          signedAt: row.createdAt.toISOString(),
          endedBy: row.endedBy,
          endReason: row.endReason,
        })),
      ),
    )
  })

  const signAgreement = Effect.fn("HelpdeskService.signAgreement")(function* (
    input: Schema.Codec.Encoded<typeof SignAgreementInput>,
  ) {
    const { principal, targets, allowance, ...terms } = yield* inLegalEntity(
      SignAgreementInput,
      HelpdeskCapabilities.serviceAgreementConfigure,
    )(input)

    const { tenantId, customerId, startsOn, endsOn } = terms
    yield* requireCustomer(customers, terms, customerId)
    const id = uuidv7()

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const rows = yield* database
          .query(
            (db) =>
              db
                .insert(serviceAgreements)
                .values({
                  id,
                  ...terms,
                  allowanceMinutes: allowance?.minutes ?? null,
                  allowancePer: allowance?.per ?? null,
                  signedBy: principal.userAccountId,
                })
                .returning(),
            "helpdesk.agreement.sign",
          )
          .pipe(
            Effect.mapError((error) =>
              isDatabaseConstraint(error, "service_agreements_no_overlap", "23P01")
                ? new ServiceAgreementOverlaps({ tenantId, customerId, startsOn, endsOn })
                : error,
            ),
          )

        yield* database.query(
          (db) =>
            db
              .insert(serviceAgreementTargets)
              .values(targets.map((target) => ({ ...target, tenantId, agreementId: id }))),
          "helpdesk.agreement.promise",
        )

        return (yield* describe(tenantId, rows))[0]!
      }),
      "helpdesk.agreement.sign.atomic",
    )
  })

  const endAgreement = Effect.fn("HelpdeskService.endAgreement")(function* (
    input: Schema.Codec.Encoded<typeof EndAgreementInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(EndAgreementInput)(input)
    const { principal, tenantId, agreementId, endsOn, reason } = decoded

    const one = and(eq(serviceAgreements.tenantId, tenantId), eq(serviceAgreements.id, agreementId))

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const [row] = yield* database.query(
          (db) => db.select().from(serviceAgreements).where(one).for("update"),
          "helpdesk.agreement.lock",
        )

        if (row === undefined) {
          return yield* Effect.fail(new ServiceAgreementNotFound({ tenantId, agreementId }))
        }

        yield* authorization.authorize({
          principal,
          tenantId,
          legalEntityId: row.legalEntityId,
          capability: HelpdeskCapabilities.serviceAgreementConfigure,
        })

        if (
          row.endedBy !== null ||
          endsOn < row.startsOn ||
          (row.endsOn !== null && endsOn >= row.endsOn)
        ) {
          return yield* Effect.fail(
            new ServiceAgreementPeriodInvalid({
              tenantId,
              agreementId,
              startsOn: row.startsOn,
              endsOn: row.endsOn,
            }),
          )
        }

        const ended = yield* database.query(
          (db) =>
            db
              .update(serviceAgreements)
              .set({ endsOn, endedBy: principal.userAccountId, endReason: reason })
              .where(one)
              .returning(),
          "helpdesk.agreement.end",
        )

        return (yield* describe(tenantId, ended))[0]!
      }),
      "helpdesk.agreement.end.atomic",
    )
  })

  const listAgreements = Effect.fn("HelpdeskService.listAgreements")(function* (
    input: Schema.Codec.Encoded<typeof ListAgreementsInput>,
  ) {
    const { tenantId, legalEntityId, customerId } = yield* inLegalEntity(
      ListAgreementsInput,
      HelpdeskCapabilities.ticketRead,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(serviceAgreements)
          .where(
            and(
              eq(serviceAgreements.tenantId, tenantId),
              eq(serviceAgreements.legalEntityId, legalEntityId),
              customerId === undefined ? undefined : eq(serviceAgreements.customerId, customerId),
            ),
          )
          .orderBy(desc(serviceAgreements.startsOn), desc(serviceAgreements.id)),
      "helpdesk.agreement.list",
    )

    return yield* describe(tenantId, rows)
  })

  const serviceReport = Effect.fn("HelpdeskService.serviceReport")(function* (
    input: Schema.Codec.Encoded<typeof ServiceReportInput>,
  ) {
    const { from, to, customerId, tenantId, legalEntityId } = yield* inLegalEntity(
      ServiceReportInput,
      HelpdeskCapabilities.ticketRead,
    )(input)

    const { timeZone } = yield* calendar.hoursOf({ tenantId, legalEntityId })

    return summarizeService(
      yield* endedClocks(
        database,
        { tenantId, legalEntityId, customerId },
        new Date(instantIn(timeZone, from, 0)),
        new Date(instantIn(timeZone, addDays(to, 1), 0)),
      ),
    )
  })

  return {
    signAgreement,
    endAgreement,
    listAgreements,
    serviceReport,
  } satisfies ServiceAgreements
}
