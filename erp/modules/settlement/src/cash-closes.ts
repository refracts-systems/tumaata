import { and, desc, eq } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { cashCloses, cashDrawers } from "../../../../db/schema/settlement.ts"
import {
  CalendarDate,
  Database,
  type DatabaseFailure,
  FinancialMajorAmount,
  formatSignedMinor,
  isDatabaseConstraint,
  requireExactMajorToMinor,
  requireSignedMajorToMinor,
  TrimmedText,
  Uuid,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import { Principal, type TenantTimeZoneUnknown } from "../../../../framework/modules/auth/mod.ts"
import {
  type AuthorizationDenied,
  AuthorizationService,
  legalEntityCommand,
  reachingCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { GeneralLedgerService, type PostEntryFailure } from "../../accounting/mod.ts"
import { LegalEntityDayService, type LegalEntityNotFound } from "../../party/mod.ts"
import { SettlementCapabilities } from "./capabilities.ts"
import { makeCashDays } from "./cash-days.ts"
import {
  CashCloseInvalid,
  CashCloseNotFound,
  CashDrawerNotConfigured,
  SettlementIdInUse,
} from "./errors.ts"

const ScopedInput = { principal: Principal, tenantId: Uuid }
const EntityInput = { ...ScopedInput, legalEntityId: Uuid }
const Reason = TrimmedText(500)

/** The account the cash is kept in, and the bank account it is deposited to. */
export const CashDrawer = Schema.Struct({ drawerAccountId: Uuid, bankAccountId: Uuid })

export const ConfigureCashDrawerInput = Schema.Struct({ ...EntityInput, ...CashDrawer.fields })

export const ListCashClosesInput = Schema.Struct(EntityInput)

export const CountCashInput = Schema.Struct({
  ...EntityInput,
  /** Chosen by the client, so a retry returns the recorded count. */
  closeId: Schema.optionalKey(Uuid),
  day: CalendarDate,
  counted: FinancialMajorAmount,
  /** Required when the cash differs from the ledger. */
  reason: Schema.optionalKey(Reason),
})

const DecideInput = { ...ScopedInput, closeId: Uuid }

export const ApproveCashCloseInput = Schema.Struct(DecideInput)

export const ReturnCashCloseInput = Schema.Struct({ ...DecideInput, reason: Reason })

export const ReopenCashDayInput = Schema.Struct({ ...DecideInput, reason: Reason })

export const CashClose = Schema.Struct({
  id: Uuid,
  legalEntityId: Uuid,
  day: CalendarDate,
  /** `counted` waits for a supervisor because the cash differs from the ledger. */
  status: Schema.Literals(["counted", "closed", "returned", "reopened"]),
  /** Signed: what the ledger holds in the drawer at the end of the day. */
  expected: Schema.String,
  counted: FinancialMajorAmount,
  /** Signed: counted less expected. */
  difference: Schema.String,
  reason: Schema.NullOr(Schema.String),
  countedBy: Schema.String,
  countedAt: Schema.String,
  decidedBy: Schema.NullOr(Schema.String),
  /** Why the count was returned or the day reopened. */
  decisionReason: Schema.NullOr(Schema.String),
  /** The deposit and the difference; null when nothing was posted. */
  journalEntryId: Schema.NullOr(Uuid),
})

export type CashClose = Schema.Schema.Type<typeof CashClose>

export const CashDays = Schema.Struct({
  drawer: Schema.NullOr(CashDrawer),
  /** The newest first, at most 100. */
  closes: Schema.Array(CashClose),
})

export type CashDays = Schema.Schema.Type<typeof CashDays>

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

type DecisionFailure = CashCloseInvalid | CashCloseNotFound | CommonFailure

/** Counting the cash of a day, and depositing it (ADR-0193). */
export interface CashCloseService {
  readonly configureDrawer: (
    input: Schema.Codec.Encoded<typeof ConfigureCashDrawerInput>,
  ) => Effect.Effect<CashDays, CashCloseInvalid | CommonFailure>
  readonly list: (
    input: Schema.Codec.Encoded<typeof ListCashClosesInput>,
  ) => Effect.Effect<CashDays, CommonFailure>
  /** Closes the day when the cash agrees with the ledger; otherwise it waits for a supervisor. */
  readonly count: (
    input: Schema.Codec.Encoded<typeof CountCashInput>,
  ) => Effect.Effect<
    CashClose,
    | CashCloseInvalid
    | CashDrawerNotConfigured
    | LegalEntityNotFound
    | SettlementIdInUse
    | TenantTimeZoneUnknown
    | PostEntryFailure
  >
  /** Accepts a difference and closes the day; never by the person who counted. */
  readonly approve: (
    input: Schema.Codec.Encoded<typeof ApproveCashCloseInput>,
  ) => Effect.Effect<CashClose, DecisionFailure | PostEntryFailure>
  /** Sends a count back, so the day can be counted again. */
  readonly sendBack: (
    input: Schema.Codec.Encoded<typeof ReturnCashCloseInput>,
  ) => Effect.Effect<CashClose, DecisionFailure>
  /** Opens the last closed day again. What was posted stays; the next count takes the cash since. */
  readonly reopen: (
    input: Schema.Codec.Encoded<typeof ReopenCashDayInput>,
  ) => Effect.Effect<CashClose, DecisionFailure>
}

export const CashCloseService = Context.Service<CashCloseService>("tumaata/CashCloseService")

const minor = (value: string) => requireExactMajorToMinor(value, 2)
const major = (value: bigint) => formatSignedMinor(value, 2)

type Row = typeof cashCloses.$inferSelect

const signed = (value: string) => major(requireSignedMajorToMinor(value, 2))

const closeOf = (row: Row): CashClose => ({
  id: row.id,
  legalEntityId: row.legalEntityId,
  day: row.day,
  status: row.status,
  expected: signed(row.expected),
  counted: signed(row.counted),
  difference: major(minor(row.counted) - requireSignedMajorToMinor(row.expected, 2)),
  reason: row.reason,
  countedBy: row.countedBy,
  countedAt: row.createdAt.toISOString(),
  decidedBy: row.decidedBy,
  decisionReason: row.decisionReason,
  journalEntryId: row.journalEntryId,
})

type Amount = { readonly debit: string; readonly credit: string }

/** A signed amount as a line: positive on the debit side. Zero gives no line. */
const line = <A extends object>(account: A, amount: bigint): ReadonlyArray<A & Amount> =>
  amount === 0n
    ? []
    : [
        amount > 0n
          ? { ...account, debit: major(amount), credit: "0" }
          : { ...account, debit: "0", credit: major(-amount) },
      ]

/** Moves the counted cash to the bank, empties the drawer, and books what is over or short. */
export const cashCloseLines = (
  drawer: Schema.Schema.Type<typeof CashDrawer>,
  expected: bigint,
  counted: bigint,
) => [
  ...line({ accountId: drawer.bankAccountId }, counted),
  ...line({ role: "cash_over_short" as const }, expected - counted),
  ...line({ accountId: drawer.drawerAccountId }, -expected),
]

export const makeCashCloseService = Effect.gen(function* () {
  const database = yield* Database
  const ledger = yield* GeneralLedgerService
  const entityDays = yield* LegalEntityDayService
  const authorization = yield* AuthorizationService
  const ofEntity = legalEntityCommand(authorization)
  const reaching = reachingCommand(authorization)
  const days = makeCashDays(database)

  const invalid = (tenantId: string, reason: string) =>
    Effect.fail(new CashCloseInvalid({ tenantId, reason }))

  const find = (tenantId: string, closeId: string) =>
    database
      .query(
        (db) =>
          db
            .select()
            .from(cashCloses)
            .where(and(eq(cashCloses.tenantId, tenantId), eq(cashCloses.id, closeId))),
        "settlement.cash_close.read",
      )
      .pipe(Effect.map((rows) => rows[0]))

  const view = ({
    tenantId,
    legalEntityId,
  }: {
    readonly tenantId: string
    readonly legalEntityId: string
  }) =>
    Effect.gen(function* () {
      const drawer = yield* days.drawerOf({ tenantId, legalEntityId })

      const rows = yield* database.query(
        (db) =>
          db
            .select()
            .from(cashCloses)
            .where(
              and(eq(cashCloses.tenantId, tenantId), eq(cashCloses.legalEntityId, legalEntityId)),
            )
            .orderBy(desc(cashCloses.day), desc(cashCloses.createdAt))
            .limit(100),
        "settlement.cash_close.list",
      )

      return { drawer: drawer ?? null, closes: rows.map(closeOf) } satisfies CashDays
    })

  /** Posts the deposit and the difference of a count; null when there was no cash at all. */
  const post = (
    principal: Schema.Schema.Type<typeof Principal>,
    close: Pick<
      Row,
      | "id"
      | "tenantId"
      | "legalEntityId"
      | "day"
      | "expected"
      | "counted"
      | "drawerAccountId"
      | "bankAccountId"
    >,
  ) => {
    const lines = cashCloseLines(
      close,
      requireSignedMajorToMinor(close.expected, 2),
      minor(close.counted),
    )

    return lines.length === 0
      ? Effect.succeed(null)
      : ledger
          .postDocumentEntry({
            principal,
            tenantId: close.tenantId,
            legalEntityId: close.legalEntityId,
            postingDate: close.day,
            reference: `settlement/cash_close/${close.id}`,
            description: `cash close ${close.day}`,
            source: { type: "settlement.cash_close", id: close.id },
            lines,
          })
          .pipe(Effect.map((entry) => entry.id))
  }

  const configureDrawer = Effect.fn("CashCloseService.configureDrawer")(function* (
    input: Schema.Codec.Encoded<typeof ConfigureCashDrawerInput>,
  ) {
    const { tenantId, legalEntityId, drawerAccountId, bankAccountId } = yield* ofEntity(
      ConfigureCashDrawerInput,
      SettlementCapabilities.cashDrawerConfigure,
    )(input)

    if (drawerAccountId === bankAccountId) {
      return yield* invalid(tenantId, "the drawer and the bank are one account")
    }

    yield* database.withTransaction(
      Effect.gen(function* () {
        yield* days.lock({ tenantId, legalEntityId }, "count")
        const held = yield* days.lastHeld({ tenantId, legalEntityId })

        if (held?.status === "counted") {
          return yield* invalid(tenantId, "a count waits for a decision")
        }

        yield* database
          .query(
            (db) =>
              db
                .insert(cashDrawers)
                .values({ tenantId, legalEntityId, drawerAccountId, bankAccountId })
                .onConflictDoUpdate({
                  target: [cashDrawers.tenantId, cashDrawers.legalEntityId],
                  set: { drawerAccountId, bankAccountId, updatedAt: new Date() },
                }),
            "settlement.cash_drawer.configure",
          )
          .pipe(
            Effect.mapError((error) =>
              ["cash_drawers_drawer_account_fkey", "cash_drawers_bank_account_fkey"].some((name) =>
                isDatabaseConstraint(error, name, "23503"),
              )
                ? new CashCloseInvalid({ tenantId, reason: "an account is not in the chart" })
                : error,
            ),
          )
      }),
      "settlement.cash_drawer.configure.atomic",
    )

    return yield* view({ tenantId, legalEntityId })
  })

  const list = Effect.fn("CashCloseService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListCashClosesInput>,
  ) {
    return yield* view(
      yield* ofEntity(ListCashClosesInput, SettlementCapabilities.reportRead)(input),
    )
  })

  /** Why a day cannot be counted now, if it cannot. */
  const countProblem = (
    day: string,
    today: string,
    held: { readonly day: string; readonly status: string } | undefined,
  ) => {
    if (day > today) return "the day has not begun"

    if (held?.status === "counted") return "an earlier count waits for a decision"

    return held !== undefined && day <= held.day ? "the day is closed already" : undefined
  }

  const repeated = (
    row: Row,
    input: { readonly legalEntityId: string; readonly day: string; readonly counted: string },
  ) =>
    row.legalEntityId === input.legalEntityId &&
    row.day === input.day &&
    minor(row.counted) === minor(input.counted)

  const count = Effect.fn("CashCloseService.count")(function* (
    input: Schema.Codec.Encoded<typeof CountCashInput>,
  ) {
    const decoded = yield* ofEntity(CountCashInput, SettlementCapabilities.cashCount)(input)
    const { principal, tenantId, legalEntityId, day, counted } = decoded
    const entity = { tenantId, legalEntityId }
    const id = decoded.closeId ?? uuidv7()

    return yield* database.withTransaction(
      Effect.gen(function* () {
        // Waits for payments being recorded, so the expected amount has them all.
        yield* days.lock(entity, "count")
        const recorded = yield* find(tenantId, id)

        if (recorded !== undefined) {
          return repeated(recorded, decoded)
            ? closeOf(recorded)
            : yield* Effect.fail(new SettlementIdInUse({ tenantId, id }))
        }

        const drawer = yield* days.drawerOf(entity)

        if (drawer === undefined) {
          return yield* Effect.fail(new CashDrawerNotConfigured(entity))
        }

        const { today } = yield* entityDays.current(entity)
        const problem = countProblem(day, today, yield* days.lastHeld(entity))

        if (problem !== undefined) return yield* invalid(tenantId, problem)

        const expected = yield* ledger.accountBalance({
          ...entity,
          accountId: drawer.drawerAccountId,
          asOf: day,
        })

        const agrees = requireSignedMajorToMinor(expected, 2) === minor(counted)

        if (!agrees && decoded.reason === undefined) {
          return yield* invalid(tenantId, "a difference needs a reason")
        }

        const close = { id, ...entity, ...drawer, day, expected, counted }

        const [row] = yield* database.query(
          (db) =>
            db
              .insert(cashCloses)
              .values({
                ...close,
                reason: decoded.reason ?? null,
                countedBy: principal.userAccountId,
              })
              .returning(),
          "settlement.cash_close.count",
        )

        return agrees ? yield* settle(row!, principal, null) : closeOf(row!)
      }),
      "settlement.cash_close.count.atomic",
    )
  })

  const write = (row: Row, change: Partial<typeof cashCloses.$inferInsert>) =>
    database
      .query(
        (db) =>
          db
            .update(cashCloses)
            .set({ ...change, updatedAt: new Date() })
            .where(and(eq(cashCloses.tenantId, row.tenantId), eq(cashCloses.id, row.id)))
            .returning(),
        "settlement.cash_close.write",
      )
      .pipe(Effect.map((rows) => closeOf(rows[0]!)))

  /** Posts and closes; the supervisor is null when the cash agreed. */
  const settle = (
    row: Row,
    principal: Schema.Schema.Type<typeof Principal>,
    decidedBy: string | null,
  ) =>
    Effect.gen(function* () {
      const journalEntryId = yield* post(principal, row)

      return yield* write(row, { status: "closed", decidedBy, journalEntryId })
    })

  type Decision = { readonly tenantId: string; readonly closeId: string }

  /** Runs a decision on a close under the lock of its legal entity, once the caller may take it. */
  const decide = <A, E>(
    { tenantId, closeId }: Decision,
    require: (legalEntityId: string | null) => Effect.Effect<void, AuthorizationDenied>,
    decision: (row: Row) => Effect.Effect<A, E>,
  ) =>
    database.withTransaction(
      Effect.gen(function* () {
        const named = yield* find(tenantId, closeId)

        // A limited person is refused, not told, when the close does not exist.
        if (named === undefined) {
          yield* require(null)

          return yield* Effect.fail(new CashCloseNotFound({ tenantId, closeId }))
        }

        yield* require(named.legalEntityId)
        yield* days.lock(named, "count")

        return yield* decision((yield* find(tenantId, closeId))!)
      }),
      "settlement.cash_close.decide.atomic",
    )

  const approve = Effect.fn("CashCloseService.approve")(function* (
    input: Schema.Codec.Encoded<typeof ApproveCashCloseInput>,
  ) {
    const { decoded, require } = yield* reaching(
      ApproveCashCloseInput,
      SettlementCapabilities.cashCloseApprove,
    )(input)

    const supervisor = decoded.principal.userAccountId

    return yield* decide(decoded, require, (row) =>
      Effect.gen(function* () {
        if (row.countedBy === supervisor) {
          return yield* invalid(decoded.tenantId, "the person who counted cannot approve")
        }

        // A repeated approval returns the close it made.
        if (row.status === "closed" && row.decidedBy === supervisor) return closeOf(row)

        if (row.status !== "counted") {
          return yield* invalid(decoded.tenantId, "the count does not wait for a decision")
        }

        return yield* settle(row, decoded.principal, supervisor)
      }),
    )
  })

  const sendBack = Effect.fn("CashCloseService.sendBack")(function* (
    input: Schema.Codec.Encoded<typeof ReturnCashCloseInput>,
  ) {
    const { decoded, require } = yield* reaching(
      ReturnCashCloseInput,
      SettlementCapabilities.cashCloseApprove,
    )(input)

    return yield* decide(decoded, require, (row) =>
      Effect.gen(function* () {
        if (row.status !== "counted") {
          return yield* invalid(decoded.tenantId, "the count does not wait for a decision")
        }

        return yield* write(row, {
          status: "returned",
          decidedBy: decoded.principal.userAccountId,
          decisionReason: decoded.reason,
        })
      }),
    )
  })

  const reopen = Effect.fn("CashCloseService.reopen")(function* (
    input: Schema.Codec.Encoded<typeof ReopenCashDayInput>,
  ) {
    const { decoded, require } = yield* reaching(
      ReopenCashDayInput,
      SettlementCapabilities.cashDayReopen,
    )(input)

    return yield* decide(decoded, require, (row) =>
      Effect.gen(function* () {
        const last = yield* days.lastHeld(row)

        if (row.status !== "closed" || last?.id !== row.id) {
          return yield* invalid(decoded.tenantId, "only the last closed day can be reopened")
        }

        return yield* write(row, {
          status: "reopened",
          reopenedBy: decoded.principal.userAccountId,
          decisionReason: decoded.reason,
        })
      }),
    )
  })

  return { configureDrawer, list, count, approve, sendBack, reopen } satisfies CashCloseService
})

export const CashClosesLive = Layer.effect(CashCloseService, makeCashCloseService)
