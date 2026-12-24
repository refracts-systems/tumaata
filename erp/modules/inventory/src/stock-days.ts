import { and, desc, eq, sql } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { stockDayChanges } from "../../../../db/schema/inventory.ts"
import {
  addDays,
  CalendarDate,
  Database,
  type DatabaseFailure,
  isDatabaseConstraint,
  TrimmedText,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import { Principal, type TenantTimeZoneUnknown } from "../../../../framework/modules/auth/mod.ts"
import {
  type AuthorizationDenied,
  AuthorizationService,
  legalEntityCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { LegalEntityDayService, type LegalEntityNotFound } from "../../party/mod.ts"
import { InventoryCapabilities } from "./capabilities.ts"
import { StockDayClosed, StockDayInvalid } from "./errors.ts"

const EntityInput = { principal: Principal, tenantId: Uuid, legalEntityId: Uuid }

export const GetStockDaysInput = Schema.Struct(EntityInput)

export const CloseStockDayInput = Schema.Struct({ ...EntityInput, day: CalendarDate })

export const ReopenStockDayInput = Schema.Struct({
  ...EntityInput,
  day: CalendarDate,
  reason: TrimmedText(500),
})

export const StockDayChange = Schema.Struct({
  number: Schema.Int,
  action: Schema.Literals(["closed", "reopened"]),
  day: CalendarDate,
  closedThrough: CalendarDate,
  timeZone: Schema.String,
  reason: Schema.NullOr(Schema.String),
  actedBy: Schema.String,
  actedAt: Schema.String,
})

/** Which stock days of a legal entity are closed, and who closed or reopened them (ADR-0192). */
export const StockDays = Schema.Struct({
  legalEntityId: Uuid,
  timeZone: Schema.String,
  today: CalendarDate,
  /** No stock movement is accepted for this day or an earlier one; null when none was closed. */
  closedThrough: Schema.NullOr(CalendarDate),
  /** The newest first, at most 100. */
  changes: Schema.Array(StockDayChange),
})

export type StockDays = Schema.Schema.Type<typeof StockDays>

type Failure =
  | AuthorizationDenied
  | DatabaseFailure
  | LegalEntityNotFound
  | TenantTimeZoneUnknown
  | Schema.SchemaError

export interface StockDayService {
  readonly get: (
    input: Schema.Codec.Encoded<typeof GetStockDaysInput>,
  ) => Effect.Effect<StockDays, Failure>
  /** Closes a day and every day before it. Closing the last closed day again changes nothing. */
  readonly close: (
    input: Schema.Codec.Encoded<typeof CloseStockDayInput>,
  ) => Effect.Effect<StockDays, StockDayInvalid | Failure>
  /** Opens a closed day and every day after it; the days before it stay closed. */
  readonly reopen: (
    input: Schema.Codec.Encoded<typeof ReopenStockDayInput>,
  ) => Effect.Effect<StockDays, StockDayInvalid | Failure>
}

export const StockDayService = Context.Service<StockDayService>("tumaata/StockDayService")

/** Names the refusal of the trigger that guards a closed day (`INV-DAY-1`). */
export const refuseClosedDay =
  (tenantId: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.mapError(effect, (error) =>
      isDatabaseConstraint(error, "stock_day_closed", "23514")
        ? new StockDayClosed({ tenantId })
        : error,
    )

/**
 * Tells the trigger which day the movements written next belong to. Without one they belong to the
 * moment they are written.
 */
export const stockDate = (day: string | undefined) =>
  sql`select set_config('tumaata.stock_date', ${day ?? ""}, true)`

export const makeStockDayService = Effect.gen(function* () {
  const database = yield* Database
  const days = yield* LegalEntityDayService
  const authorized = legalEntityCommand(yield* AuthorizationService)

  type Entity = { readonly tenantId: string; readonly legalEntityId: string }

  const changesOf = ({ tenantId, legalEntityId }: Entity) =>
    database.query(
      (db) =>
        db
          .select()
          .from(stockDayChanges)
          .where(
            and(
              eq(stockDayChanges.tenantId, tenantId),
              eq(stockDayChanges.legalEntityId, legalEntityId),
            ),
          )
          .orderBy(desc(stockDayChanges.number))
          .limit(100),
      "inventory.stock_day.list",
    )

  const view = (entity: Entity) =>
    Effect.gen(function* () {
      const { timeZone, today } = yield* days.current(entity)
      const changes = yield* changesOf(entity)

      return {
        legalEntityId: entity.legalEntityId,
        timeZone,
        today,
        closedThrough: changes[0]?.closedThrough ?? null,
        changes: changes.map((change) => ({
          number: change.number,
          action: change.action,
          day: change.day,
          closedThrough: change.closedThrough,
          timeZone: change.timeZone,
          reason: change.reason,
          actedBy: change.actedBy,
          actedAt: change.createdAt.toISOString(),
        })),
      } satisfies StockDays
    })

  /** Waits for the movements being written, then records the change the current state allows. */
  const change = (
    input: Entity & { readonly principal: { readonly userAccountId: string } },
    decide: (state: StockDays) => Effect.Effect<
      | {
          readonly action: "closed" | "reopened"
          readonly day: string
          readonly closedThrough: string
          readonly reason: string | null
        }
      | undefined,
      StockDayInvalid
    >,
  ) =>
    database.withTransaction(
      Effect.gen(function* () {
        yield* database.transaction(
          (tx) =>
            tx.execute(
              sql`select pg_advisory_xact_lock(hashtextextended(${`inventory.stock_day:${input.tenantId}:${input.legalEntityId}`}, 0))`,
            ),
          "inventory.stock_day.lock",
        )

        const state = yield* view(input)
        const decided = yield* decide(state)

        if (decided === undefined) return state

        yield* database.transaction(
          (tx) =>
            tx.insert(stockDayChanges).values({
              tenantId: input.tenantId,
              legalEntityId: input.legalEntityId,
              number: (state.changes[0]?.number ?? 0) + 1,
              ...decided,
              // The end of the last closed day by the entity's clock.
              closedUntil: sql`((${decided.closedThrough}::date + 1)::timestamp at time zone ${state.timeZone})`,
              timeZone: state.timeZone,
              actedBy: input.principal.userAccountId,
            }),
          "inventory.stock_day.change",
        )

        return yield* view(input)
      }),
      "inventory.stock_day.atomic",
    )

  const get = Effect.fn("StockDayService.get")(function* (
    input: Schema.Codec.Encoded<typeof GetStockDaysInput>,
  ) {
    return yield* view(yield* authorized(GetStockDaysInput, InventoryCapabilities.stockRead)(input))
  })

  const close = Effect.fn("StockDayService.close")(function* (
    input: Schema.Codec.Encoded<typeof CloseStockDayInput>,
  ) {
    const decoded = yield* authorized(
      CloseStockDayInput,
      InventoryCapabilities.stockDayClose,
    )(input)

    const { tenantId, legalEntityId, day } = decoded

    const invalid = (reason: string) =>
      Effect.fail(new StockDayInvalid({ tenantId, legalEntityId, day, reason }))

    return yield* change(decoded, ({ closedThrough, today }) => {
      if (day > today) return invalid("the day has not begun")

      if (closedThrough === day) return Effect.succeed(undefined)

      return closedThrough !== null && day < closedThrough
        ? invalid("a later day is closed already")
        : Effect.succeed({ action: "closed", day, closedThrough: day, reason: null })
    })
  })

  const reopen = Effect.fn("StockDayService.reopen")(function* (
    input: Schema.Codec.Encoded<typeof ReopenStockDayInput>,
  ) {
    const decoded = yield* authorized(
      ReopenStockDayInput,
      InventoryCapabilities.stockDayReopen,
    )(input)

    const { tenantId, legalEntityId, day, reason } = decoded

    return yield* change(decoded, ({ closedThrough }) =>
      closedThrough === null || day > closedThrough
        ? Effect.fail(
            new StockDayInvalid({ tenantId, legalEntityId, day, reason: "the day is not closed" }),
          )
        : Effect.succeed({ action: "reopened", day, closedThrough: addDays(day, -1), reason }),
    )
  })

  return { get, close, reopen } satisfies StockDayService
})

export const StockDaysLive = Layer.effect(StockDayService, makeStockDayService)
