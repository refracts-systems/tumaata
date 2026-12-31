import * as Schema from "effect/Schema"

import * as Domain from "../../../../framework/foundation/domain-model/mod.ts"
import {
  CancellationDecision,
  ConfirmationDecision,
  decideCancellation,
  decideConfirmation,
} from "../src/order-lifecycle.ts"

/**
 * The status of one order and its confirmation key (PRC-PO-1, PRC-PO-3). It asks the decisions that both stores
 * ask. That one key never confirms two orders is a unique constraint of PostgreSQL and not proved
 * here.
 */
const OrderId = Schema.String.pipe(Schema.brand("ProvenOrderId"))

export class Refused extends Domain.Rejection("Refused") {}

export class Confirmed extends Domain.Event("Confirmed", { key: Schema.String }) {}

export class Cancelled extends Domain.Event("Cancelled", {}) {}

export class Confirm extends Domain.Command("Confirm", {
  input: { target: OrderId, key: Schema.String },
  events: [Confirmed],
  rejects: [Refused],
}) {}

export class Cancel extends Domain.Command("Cancel", {
  input: { target: OrderId },
  events: [Cancelled],
  rejects: [Refused],
}) {}

export class PurchaseOrderLife extends Domain.Aggregate("PurchaseOrderLife", {
  id: OrderId,
  state: Schema.Struct({
    status: Schema.Literals(["draft", "confirmed", "cancelled"]),
    confirmationIdempotencyKey: Schema.NullOr(Schema.String),
    confirmations: Schema.BigInt,
  }),
  initial: { status: "draft", confirmationIdempotencyKey: null, confirmations: 0n },
  commands: [Confirm, Cancel],
  keyOf: (cmd) => cmd.target,
  decide: {
    Confirm: (order, cmd) =>
      ConfirmationDecision.$match(decideConfirmation(order, cmd.key), {
        Confirm: () => [new Confirmed({ key: cmd.key })],
        Existing: () => [],
        IdempotencyConflict: () => new Refused(),
        InvalidState: () => new Refused(),
      }),
    Cancel: (order) =>
      CancellationDecision.$match(decideCancellation(order.status), {
        Cancel: () => [new Cancelled()],
        AlreadyCancelled: () => [],
        InvalidState: () => new Refused(),
      }),
  },
  evolve: {
    Confirmed: (order, event) => ({
      status: "confirmed" as const,
      confirmationIdempotencyKey: event.key,
      confirmations: order.confirmations + 1n,
    }),
    Cancelled: (order) => ({ ...order, status: "cancelled" as const }),
  },
  invariants: {
    OnlyADraftHasNoConfirmationKey: (order) =>
      (order.status === "draft") === (order.confirmationIdempotencyKey === null),
    AnOrderIsConfirmedAtMostOnce: (order) =>
      order.confirmations === (order.status === "draft" ? 0n : 1n),
  },
  transitions: {
    AnOrderNeverGoesBack: ({ before, after }) =>
      (before.status !== "draft" || after.status !== "cancelled") &&
      (before.status !== "confirmed" || after.status !== "draft") &&
      (before.status !== "cancelled" || after.status === "cancelled"),
    TheConfirmationKeyNeverChanges: ({ before, after }) =>
      before.confirmationIdempotencyKey === null ||
      after.confirmationIdempotencyKey === before.confirmationIdempotencyKey,
  },
}) {}
