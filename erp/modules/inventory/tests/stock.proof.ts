import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"

import * as Domain from "../../../../framework/foundation/domain-model/mod.ts"
import {
  decideCorrection,
  decideReservationClose,
  hasAvailableStock,
  heldIn,
  ReservationCloseDecision,
} from "../src/stock-rules.ts"

/**
 * One balance of one item in one warehouse, in the smallest unit (INV-STOCK-1, INV-STOCK-4,
 * INV-COND-1, INV-COND-2). It asks the functions that the PostgreSQL store asks; the condition of a
 * fulfilment, which the store keeps in SQL, is written here as that statement has it.
 */
const BalanceId = Schema.String.pipe(Schema.brand("ProvenBalanceId"))

const Quantity = Schema.BigInt.check(Schema.isGreaterThanBigInt(0n))

const Condition = Schema.Literals(["available", "inspection", "blocked"])

export class Refused extends Domain.Rejection("Refused") {}

export class Received extends Domain.Event("Received", { quantity: Quantity }) {}

export class Reserved extends Domain.Event("Reserved", { quantity: Quantity }) {}

export class Released extends Domain.Event("Released", { quantity: Quantity }) {}

export class Fulfilled extends Domain.Event("Fulfilled", { quantity: Quantity }) {}

export class Left extends Domain.Event("Left", { quantity: Quantity, condition: Condition }) {}

export class ConditionChanged extends Domain.Event("ConditionChanged", {
  quantity: Quantity,
  from: Condition,
  to: Condition,
}) {}

export class Corrected extends Domain.Event("Corrected", { quantity: Schema.BigInt }) {}

const movement = { target: BalanceId, quantity: Quantity }

export class Receive extends Domain.Command("Receive", { input: movement, events: [Received] }) {}

export class Reserve extends Domain.Command("Reserve", {
  input: movement,
  events: [Reserved],
  rejects: [Refused],
}) {}

export class Release extends Domain.Command("Release", {
  input: movement,
  events: [Released],
  rejects: [Refused],
}) {}

export class Fulfil extends Domain.Command("Fulfil", {
  input: movement,
  events: [Fulfilled],
  rejects: [Refused],
}) {}

export class Leave extends Domain.Command("Leave", {
  input: { ...movement, condition: Condition },
  events: [Left],
  rejects: [Refused],
}) {}

export class ChangeCondition extends Domain.Command("ChangeCondition", {
  input: { ...movement, from: Condition, to: Condition },
  events: [ConditionChanged],
  rejects: [Refused],
}) {}

export class Correct extends Domain.Command("Correct", {
  input: { target: BalanceId, adjustment: Schema.BigInt, unitOfMeasure: Schema.String },
  events: [Corrected],
  rejects: [Refused],
}) {}

export class StockBalance extends Domain.Aggregate("StockBalance", {
  id: BalanceId,
  state: Schema.Struct({
    onHand: Schema.BigInt,
    reserved: Schema.BigInt,
    inspection: Schema.BigInt,
    blocked: Schema.BigInt,
  }),
  initial: { onHand: 0n, reserved: 0n, inspection: 0n, blocked: 0n },
  commands: [Receive, Reserve, Release, Fulfil, Leave, ChangeCondition, Correct],
  keyOf: (cmd) => cmd.target,
  decide: {
    Receive: (_, cmd) => [new Received({ quantity: cmd.quantity })],
    Reserve: (balance, cmd) =>
      hasAvailableStock(balance, cmd.quantity)
        ? [new Reserved({ quantity: cmd.quantity })]
        : new Refused(),
    // A release names a reservation of this balance, so it never exceeds what is reserved.
    Release: (balance, cmd) =>
      balance.reserved >= cmd.quantity ? [new Released({ quantity: cmd.quantity })] : new Refused(),
    Fulfil: (balance, cmd) =>
      balance.reserved >= cmd.quantity && heldIn(balance, "available") >= cmd.quantity
        ? [new Fulfilled({ quantity: cmd.quantity })]
        : new Refused(),
    Leave: (balance, cmd) =>
      hasAvailableStock(balance, cmd.quantity, cmd.condition)
        ? [new Left({ quantity: cmd.quantity, condition: cmd.condition })]
        : new Refused(),
    ChangeCondition: (balance, cmd) =>
      cmd.from !== cmd.to && heldIn(balance, cmd.from) >= cmd.quantity
        ? [new ConditionChanged({ quantity: cmd.quantity, from: cmd.from, to: cmd.to })]
        : new Refused(),
    Correct: (balance, cmd) =>
      Predicate.isTagged(
        decideCorrection({ unitOfMeasure: "pcs" }, cmd.unitOfMeasure, balance, cmd.adjustment),
        "Apply",
      )
        ? [new Corrected({ quantity: cmd.adjustment })]
        : new Refused(),
  },
  evolve: {
    Received: (balance, event) => ({ ...balance, onHand: balance.onHand + event.quantity }),
    Reserved: (balance, event) => ({ ...balance, reserved: balance.reserved + event.quantity }),
    Released: (balance, event) => ({ ...balance, reserved: balance.reserved - event.quantity }),
    Fulfilled: (balance, event) => ({
      ...balance,
      onHand: balance.onHand - event.quantity,
      reserved: balance.reserved - event.quantity,
    }),
    Left: (balance, event) => ({
      ...balance,
      onHand: balance.onHand - event.quantity,
      inspection: balance.inspection - (event.condition === "inspection" ? event.quantity : 0n),
      blocked: balance.blocked - (event.condition === "blocked" ? event.quantity : 0n),
    }),
    ConditionChanged: (balance, event) => ({
      ...balance,
      inspection:
        balance.inspection -
        (event.from === "inspection" ? event.quantity : 0n) +
        (event.to === "inspection" ? event.quantity : 0n),
      blocked:
        balance.blocked -
        (event.from === "blocked" ? event.quantity : 0n) +
        (event.to === "blocked" ? event.quantity : 0n),
    }),
    Corrected: (balance, event) => ({ ...balance, onHand: balance.onHand + event.quantity }),
  },
  invariants: {
    NoQuantityIsNegative: (balance) =>
      balance.onHand >= 0n &&
      balance.reserved >= 0n &&
      balance.inspection >= 0n &&
      balance.blocked >= 0n,
    ReservedNeverExceedsOnHand: (balance) => balance.reserved <= balance.onHand,
    ConditionsNeverExceedOnHand: (balance) =>
      balance.inspection + balance.blocked <= balance.onHand,
  },
  transitions: {
    AChangeOfConditionMovesNoStock: ({ before, after, command }) =>
      !Predicate.isTagged(command, "ChangeCondition") ||
      (after.onHand === before.onHand && after.reserved === before.reserved),
    AReservationTakesOnlyAvailableStock: ({ before, after, command }) =>
      !Predicate.isTagged(command, "Reserve") ||
      after.reserved === before.reserved ||
      after.inspection + after.blocked + after.reserved <= after.onHand,
  },
}) {}

/** One reservation: it is released or fulfilled once, and what was decided stays (INV-STOCK-1). */
const ReservationId = Schema.String.pipe(Schema.brand("ProvenReservationId"))

const Close = Schema.Literals(["release", "fulfill"])

export class Closed extends Domain.Event("Closed", { by: Close }) {}

export class CloseReservation extends Domain.Command("CloseReservation", {
  input: { target: ReservationId, by: Close },
  events: [Closed],
  rejects: [Refused],
}) {}

export class Reservation extends Domain.Aggregate("Reservation", {
  id: ReservationId,
  state: Schema.Struct({
    status: Schema.Literals(["active", "released", "fulfilled"]),
    timesClosed: Schema.BigInt,
  }),
  initial: { status: "active", timesClosed: 0n },
  commands: [CloseReservation],
  keyOf: (cmd) => cmd.target,
  decide: {
    CloseReservation: (reservation, cmd) =>
      ReservationCloseDecision.$match(decideReservationClose(reservation.status, cmd.by), {
        Apply: () => [new Closed({ by: cmd.by })],
        Existing: () => [],
        InvalidState: () => new Refused(),
      }),
  },
  evolve: {
    Closed: (reservation, event) => ({
      status: event.by === "release" ? ("released" as const) : ("fulfilled" as const),
      timesClosed: reservation.timesClosed + 1n,
    }),
  },
  invariants: {
    ClosesOnce: (reservation) =>
      reservation.timesClosed === (reservation.status === "active" ? 0n : 1n),
  },
  transitions: {
    AClosedReservationStaysAsItWasClosed: ({ before, after }) =>
      before.status === "active" || after.status === before.status,
  },
}) {}
