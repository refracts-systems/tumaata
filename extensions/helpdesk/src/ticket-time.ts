import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import type { WorkingCalendar } from "../../../erp/modules/situations/mod.ts"
import {
  addDays,
  type CalendarDate,
  calendarDateIn,
  type DatabaseService,
} from "../../../framework/foundation/mod.ts"
import type { AuthorizationServiceContract } from "../../../framework/modules/authorization/mod.ts"
import { serviceAgreements, tickets, timeEntries } from "../db/schema.ts"
import type { ServiceAllowance } from "./agreement-contract.ts"
import { allowanceOf } from "./agreements.ts"
import { HelpdeskCapabilities } from "./capabilities.ts"
import {
  ServiceAgreementNotFound,
  ServiceAgreementPeriodInvalid,
  TicketNotFound,
  TimeEntryNotFound,
  TimeEntryRefused,
} from "./errors.ts"
import type { TicketHistory, TicketRow } from "./history.ts"
import {
  type AgreementUse,
  AgreementUseInput,
  ListTimeInput,
  RecordTimeInput,
  type TicketTime,
  type TimeEntry,
  WithdrawTimeInput,
} from "./time-contract.ts"

type EntryRow = typeof timeEntries.$inferSelect

type Caller = Pick<Schema.Schema.Type<typeof RecordTimeInput>, "principal" | "tenantId">

type Capability = (typeof HelpdeskCapabilities)[keyof typeof HelpdeskCapabilities]

const toEntry = (row: EntryRow): TimeEntry => ({
  id: row.id,
  ticketId: row.ticketId,
  worker: row.worker,
  workedOn: row.workedOn,
  minutes: row.minutes,
  note: row.note,
  freeBecause: row.freeBecause,
  recordedAt: row.createdAt.toISOString(),
  withdrawnBy: row.withdrawnBy,
  withdrawnAt: row.withdrawnAt?.toISOString() ?? null,
  withdrawnBecause: row.withdrawnBecause,
})

const earliest = (left: CalendarDate, right: CalendarDate | null) =>
  right !== null && right < left ? right : left

/**
 * The days that share one allowance: the whole agreement, or the part of a month that is in it. What is
 * left of a month is gone when it ends.
 */
export const allowancePeriod = (
  agreement: { readonly startsOn: CalendarDate; readonly endsOn: CalendarDate | null },
  allowance: ServiceAllowance | null,
  on: CalendarDate,
) => {
  if (allowance?.per === "agreement") return { from: agreement.startsOn, to: agreement.endsOn }

  const first = `${on.slice(0, 7)}-01`
  const next = `${addDays(first, 31).slice(0, 7)}-01`

  return {
    from: first < agreement.startsOn ? agreement.startsOn : first,
    to: earliest(addDays(next, -1), agreement.endsOn),
  }
}

const minutesOf = (entries: ReadonlyArray<Pick<EntryRow, "minutes" | "freeBecause">>) => {
  const sum = (some: typeof entries) => some.reduce((total, { minutes }) => total + minutes, 0)

  return {
    usedMinutes: sum(entries.filter(({ freeBecause }) => freeBecause === null)),
    freeMinutes: sum(entries.filter(({ freeBecause }) => freeBecause !== null)),
  }
}

/** The agreements of a legal entity in force on a day that include time, and what is used of it. */
export const usedAllowances = Effect.fnUntraced(function* (
  database: DatabaseService,
  { tenantId, legalEntityId }: { readonly tenantId: string; readonly legalEntityId: string },
  on: CalendarDate,
) {
  const agreements = yield* database.query(
    (db) =>
      db
        .select()
        .from(serviceAgreements)
        .where(
          and(
            eq(serviceAgreements.tenantId, tenantId),
            eq(serviceAgreements.legalEntityId, legalEntityId),
            isNotNull(serviceAgreements.allowanceMinutes),
            lte(serviceAgreements.startsOn, on),
            or(isNull(serviceAgreements.endsOn), gte(serviceAgreements.endsOn, on)),
          ),
        ),
    "helpdesk.time.allowances",
  )

  if (agreements.length === 0) return []

  // Each customer has one agreement on a day, so a customer's days are added up per agreement.
  const days = yield* database.query(
    (db) =>
      db
        .select({
          customerId: tickets.customerId,
          workedOn: timeEntries.workedOn,
          minutes: sql<number>`sum(${timeEntries.minutes})::int`,
        })
        .from(timeEntries)
        .innerJoin(
          tickets,
          and(eq(tickets.tenantId, timeEntries.tenantId), eq(tickets.id, timeEntries.ticketId)),
        )
        .where(
          and(
            eq(timeEntries.tenantId, tenantId),
            eq(tickets.legalEntityId, legalEntityId),
            inArray(
              tickets.customerId,
              agreements.map(({ customerId }) => customerId),
            ),
            isNull(timeEntries.withdrawnAt),
            isNull(timeEntries.freeBecause),
            lte(timeEntries.workedOn, on),
          ),
        )
        .groupBy(tickets.customerId, timeEntries.workedOn),
    "helpdesk.time.allowances_used",
  )

  return agreements.map((agreement) => {
    const allowance = allowanceOf(agreement)
    const { from } = allowancePeriod(agreement, allowance, on)

    return {
      agreementId: agreement.id,
      included: allowance!.minutes,
      usedMinutes: days.reduce(
        (total, { customerId, workedOn, minutes }) =>
          customerId === agreement.customerId && workedOn >= from ? total + minutes : total,
        0,
      ),
    }
  })
})

export const makeTicketTime = (
  database: DatabaseService,
  authorization: AuthorizationServiceContract,
  calendar: WorkingCalendar,
  { databaseNow }: TicketHistory,
) => {
  const holds = (
    { principal, tenantId }: Caller,
    { legalEntityId }: Pick<TicketRow, "legalEntityId">,
    capability: Capability,
  ) =>
    authorization.authorize({ principal, tenantId, capability, legalEntityId }).pipe(
      Effect.as(true),
      Effect.catchTag("AuthorizationDenied", () => Effect.succeed(false)),
    )

  const findTicket = (tenantId: string, ticketId: string) =>
    database
      .query(
        (db) =>
          db
            .select()
            .from(tickets)
            .where(and(eq(tickets.tenantId, tenantId), eq(tickets.id, ticketId))),
        "helpdesk.time.ticket",
      )
      .pipe(Effect.map(([row]) => row))

  const recordTime = Effect.fn("HelpdeskService.recordTime")(function* (
    input: Schema.Codec.Encoded<typeof RecordTimeInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(RecordTimeInput)(input)
    const { principal, tenantId, ticketId, entryId, workedOn } = decoded
    const ticket = yield* findTicket(tenantId, ticketId)

    // A ticket of an entity the caller does not work for reads as missing.
    if (
      ticket === undefined ||
      !(yield* holds(decoded, ticket, HelpdeskCapabilities.ticketResolve))
    ) {
      return yield* Effect.fail(new TicketNotFound({ tenantId, ticketId }))
    }

    const { timeZone } = yield* calendar.hoursOf(ticket)
    const today = calendarDateIn(timeZone, (yield* databaseNow).getTime())!

    if (workedOn > today) {
      return yield* Effect.fail(new TimeEntryRefused({ tenantId, entryId, reason: "future" }))
    }

    const same = and(eq(timeEntries.tenantId, tenantId), eq(timeEntries.id, entryId))

    const [row] = yield* database.transaction(async (tx) => {
      await tx
        .insert(timeEntries)
        .values({
          id: entryId,
          tenantId,
          ticketId,
          worker: principal.userAccountId,
          workedOn,
          minutes: decoded.minutes,
          note: decoded.note,
          freeBecause: decoded.freeBecause ?? null,
        })
        .onConflictDoNothing()

      return tx.select().from(timeEntries).where(same)
    }, "helpdesk.time.record")

    // The id was used for other work.
    if (row === undefined || row.ticketId !== ticketId || row.worker !== principal.userAccountId) {
      return yield* Effect.fail(new TimeEntryRefused({ tenantId, entryId, reason: "id_in_use" }))
    }

    return toEntry(row)
  })

  const withdrawTime = Effect.fn("HelpdeskService.withdrawTime")(function* (
    input: Schema.Codec.Encoded<typeof WithdrawTimeInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(WithdrawTimeInput)(input)
    const { principal, tenantId, entryId, reason } = decoded
    const one = and(eq(timeEntries.tenantId, tenantId), eq(timeEntries.id, entryId))
    const missing = new TimeEntryNotFound({ tenantId, entryId })

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const [row] = yield* database.query(
          (db) => db.select().from(timeEntries).where(one).for("update"),
          "helpdesk.time.lock",
        )

        if (row === undefined) return yield* Effect.fail(missing)

        const ticket = (yield* findTicket(tenantId, row.ticketId))!

        const needed =
          row.worker === principal.userAccountId
            ? HelpdeskCapabilities.ticketResolve
            : HelpdeskCapabilities.ticketAssign

        if (!(yield* holds(decoded, ticket, needed))) return yield* Effect.fail(missing)

        if (row.withdrawnAt !== null) return toEntry(row)

        const withdrawnAt = yield* databaseNow

        const [withdrawn] = yield* database.query(
          (db) =>
            db
              .update(timeEntries)
              .set({
                withdrawnAt,
                withdrawnBy: principal.userAccountId,
                withdrawnBecause: reason,
              })
              .where(one)
              .returning(),
          "helpdesk.time.withdraw",
        )

        return toEntry(withdrawn!)
      }),
      "helpdesk.time.withdraw.atomic",
    )
  })

  const listTime = Effect.fn("HelpdeskService.listTime")(function* (
    input: Schema.Codec.Encoded<typeof ListTimeInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ListTimeInput)(input)
    const { principal, tenantId, ticketId } = decoded
    const ticket = yield* findTicket(tenantId, ticketId)

    if (
      ticket === undefined ||
      (ticket.assignee !== principal.userAccountId &&
        !(yield* holds(decoded, ticket, HelpdeskCapabilities.ticketRead)))
    ) {
      return yield* Effect.fail(new TicketNotFound({ tenantId, ticketId }))
    }

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(timeEntries)
          .where(and(eq(timeEntries.tenantId, tenantId), eq(timeEntries.ticketId, ticketId)))
          .orderBy(asc(timeEntries.workedOn), asc(timeEntries.createdAt), asc(timeEntries.id)),
      "helpdesk.time.list",
    )

    return rows.map(toEntry)
  })

  const agreementUse = Effect.fn("HelpdeskService.agreementUse")(function* (
    input: Schema.Codec.Encoded<typeof AgreementUseInput>,
  ) {
    const { principal, tenantId, agreementId, on } =
      yield* Schema.decodeUnknownEffect(AgreementUseInput)(input)

    const [agreement] = yield* database.query(
      (db) =>
        db
          .select()
          .from(serviceAgreements)
          .where(
            and(eq(serviceAgreements.tenantId, tenantId), eq(serviceAgreements.id, agreementId)),
          ),
      "helpdesk.time.agreement",
    )

    if (agreement === undefined) {
      return yield* Effect.fail(new ServiceAgreementNotFound({ tenantId, agreementId }))
    }

    const { legalEntityId, customerId, startsOn, endsOn } = agreement

    yield* authorization.authorize({
      principal,
      tenantId,
      legalEntityId,
      capability: HelpdeskCapabilities.ticketRead,
    })

    if (on < startsOn || (endsOn !== null && on > endsOn)) {
      return yield* Effect.fail(
        new ServiceAgreementPeriodInvalid({ tenantId, agreementId, startsOn, endsOn }),
      )
    }

    const allowance = allowanceOf(agreement)
    const { from, to } = allowancePeriod(agreement, allowance, on)

    // Agreements of a customer never overlap, so the day decides which one the work belongs to.
    const entries = yield* database.query(
      (db) =>
        db
          .select({
            ticketId: tickets.id,
            number: tickets.number,
            title: tickets.title,
            minutes: timeEntries.minutes,
            freeBecause: timeEntries.freeBecause,
          })
          .from(timeEntries)
          .innerJoin(
            tickets,
            and(eq(tickets.tenantId, timeEntries.tenantId), eq(tickets.id, timeEntries.ticketId)),
          )
          .where(
            and(
              eq(timeEntries.tenantId, tenantId),
              eq(tickets.legalEntityId, legalEntityId),
              eq(tickets.customerId, customerId),
              isNull(timeEntries.withdrawnAt),
              gte(timeEntries.workedOn, from),
              to === null ? undefined : lte(timeEntries.workedOn, to),
            ),
          ),
      "helpdesk.time.used",
    )

    const total = minutesOf(entries)

    return {
      agreementId,
      allowance,
      from,
      to,
      ...total,
      remainingMinutes: allowance === null ? null : allowance.minutes - total.usedMinutes,
      tickets: [...Map.groupBy(entries, ({ ticketId }) => ticketId).values()]
        .map((worked) => ({
          ticketId: worked[0]!.ticketId,
          number: worked[0]!.number,
          title: worked[0]!.title,
          ...minutesOf(worked),
        }))
        .toSorted(
          (left, right) =>
            right.usedMinutes - left.usedMinutes || left.number.localeCompare(right.number),
        ),
    } satisfies AgreementUse
  })

  return { recordTime, withdrawTime, listTime, agreementUse } satisfies TicketTime
}
