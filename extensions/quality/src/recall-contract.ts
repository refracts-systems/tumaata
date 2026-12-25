import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  type InventoryReferenceNotFound,
  type LotOnHold,
  type StockConditionChangeConflict,
  type StockConditionReasonUnknown,
  type StockUnavailable,
  type TrackedIdentityInvalid,
  type TrackedIdentityRequired,
  type TrackedIdentityUnavailable,
  TrackingCode,
} from "../../../erp/modules/inventory/mod.ts"
import {
  CalendarDate,
  type DatabaseFailure,
  InstantString,
  NonNegativeQuantity,
  type ReplicaConsistencyFailure,
  TrimmedText,
  Uuid,
} from "../../../framework/foundation/mod.ts"
import { Principal } from "../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../framework/modules/authorization/mod.ts"
import type { EventIdempotencyConflict } from "../../../framework/modules/messaging/mod.ts"
import type {
  RecallClosed,
  RecallContactRefused,
  RecallNotFound,
  RecallStillOpen,
} from "./errors.ts"

const ScopedInput = { principal: Principal, tenantId: Uuid }

const Note = TrimmedText(1000)
const Name = TrimmedText(200)

/** Who asked for it: the company itself, the supplier of the goods, or an authority. */
export const RecallOrigin = Schema.Literals(["company", "supplier", "authority"])

export const RecallStatus = Schema.Literals(["open", "closed"])

export const RecallLot = Schema.Struct({ itemId: Uuid, lot: TrackingCode })

const RecallLots = Schema.Array(RecallLot).check(Schema.isMinLength(1), Schema.isMaxLength(50))

export const OpenRecallInput = Schema.Struct({
  ...ScopedInput,
  /** Repeating the request with the same id returns the same recall. */
  recallId: Uuid,
  /** The company that answers for it. */
  legalEntityId: Uuid,
  origin: RecallOrigin,
  reference: Schema.optionalKey(Name),
  reason: Note,
  lots: RecallLots,
})

export const RecallInput = Schema.Struct({ ...ScopedInput, recallId: Uuid })

export const AddRecallLotsInput = Schema.Struct({
  ...RecallInput.fields,
  reason: Note,
  lots: RecallLots,
})

export const ListRecallsInput = Schema.Struct({
  ...ScopedInput,
  status: Schema.optionalKey(RecallStatus),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
})

/** What a customer says about one lot: what they still have, and what cannot come back. */
export const RecallAnswer = Schema.Struct({
  ...RecallLot.fields,
  held: NonNegativeQuantity,
  gone: NonNegativeQuantity,
})

export const RecordRecallContactInput = Schema.Struct({
  ...RecallInput.fields,
  /** Repeating the request with the same id records it once. */
  contactId: Uuid,
  partyId: Uuid,
  kind: Schema.Literals(["notified", "answered"]),
  method: Schema.Literals(["email", "phone", "letter", "visit", "message"]),
  /** Whom we reached. */
  person: Name,
  happenedOn: CalendarDate,
  note: Schema.optionalKey(Note),
  /** Only with an answer. One without them, such as a refusal, needs a note. */
  answers: Schema.optionalKey(Schema.Array(RecallAnswer).check(Schema.isMaxLength(50))),
})

export const CloseRecallInput = Schema.Struct({
  ...RecallInput.fields,
  /** Needed when something is still open. */
  note: Schema.optionalKey(Note),
})

export const RecallContact = Schema.Struct({
  id: Uuid,
  partyId: Uuid,
  kind: RecordRecallContactInput.fields.kind,
  method: RecordRecallContactInput.fields.method,
  person: Schema.String,
  happenedOn: CalendarDate,
  note: Schema.NullOr(Schema.String),
  answers: Schema.Array(RecallAnswer),
  recordedBy: Schema.String,
  recordedAt: InstantString,
})

export type RecallContact = Schema.Schema.Type<typeof RecallContact>

export const Recall = Schema.Struct({
  id: Uuid,
  legalEntityId: Uuid,
  number: Schema.String,
  origin: RecallOrigin,
  reference: Schema.NullOr(Schema.String),
  reason: Schema.String,
  status: RecallStatus,
  lots: Schema.Array(RecallLot),
  openedBy: Schema.String,
  openedAt: InstantString,
  closedBy: Schema.NullOr(Schema.String),
  closedAt: Schema.NullOr(InstantString),
  closingNote: Schema.NullOr(Schema.String),
})

export type Recall = Schema.Schema.Type<typeof Recall>

const Units = {
  /** What was delivered to customers, and what of it came back. */
  delivered: Schema.String,
  returned: Schema.String,
  /** What cannot come back, by the last answers. */
  gone: Schema.String,
  /** What is still expected back: delivered, less returned and gone. */
  expected: Schema.String,
}

/** One lot everywhere, in its own unit of measure. */
export const RecalledLot = Schema.Struct({
  ...RecallLot.fields,
  sku: Schema.String,
  itemName: Schema.String,
  unitOfMeasure: Schema.String,
  /** What is in our warehouses, and how much of it cannot be used. */
  onHand: Schema.String,
  onHold: Schema.String,
  ...Units,
  /** Some movements name no customer the caller can see, so somebody may be missing (ADR-0210). */
  incomplete: Schema.Boolean,
})

export type RecalledLot = Schema.Schema.Type<typeof RecalledLot>

export const RecallCustomer = Schema.Struct({
  partyId: Uuid,
  partyName: Schema.String,
  /** The first time they were told, and the last time they answered. */
  notifiedOn: Schema.NullOr(CalendarDate),
  answeredOn: Schema.NullOr(CalendarDate),
  lots: Schema.Array(
    Schema.Struct({
      ...RecallLot.fields,
      ...Units,
      /** What they still had when they answered last; null without an answer about this lot. */
      held: Schema.NullOr(Schema.String),
    }),
  ),
})

export type RecallCustomer = Schema.Schema.Type<typeof RecallCustomer>

/** How far a recall is, from the movements of its lots and what customers said. */
export const RecallReport = Schema.Struct({
  lots: Schema.Array(RecalledLot),
  /** Everybody who ever received some of it, who has the most to give back first. */
  customers: Schema.Array(RecallCustomer),
  counts: Schema.Struct({
    customers: Schema.Int,
    notified: Schema.Int,
    answered: Schema.Int,
  }),
  /** Nothing is expected back, and every movement names its customer. */
  complete: Schema.Boolean,
})

export type RecallReport = Schema.Schema.Type<typeof RecallReport>

export const RecallDetail = Schema.Struct({
  recall: Recall,
  contacts: Schema.Array(RecallContact),
  /** As it is now, or as it was when the recall was closed. */
  report: RecallReport,
})

export type RecallDetail = Schema.Schema.Type<typeof RecallDetail>

type Failure =
  | AuthorizationDenied
  | DatabaseFailure
  | EventIdempotencyConflict
  | ReplicaConsistencyFailure
  | Schema.SchemaError

type HoldFailure =
  | InventoryReferenceNotFound
  | LotOnHold
  | StockConditionChangeConflict
  | StockConditionReasonUnknown
  | StockUnavailable
  | TrackedIdentityInvalid
  | TrackedIdentityRequired
  | TrackedIdentityUnavailable

/** Goods taken back from the market (ADR-0230). */
export interface RecallService {
  /** Opens a recall and blocks its lots everywhere, which needs the right to hold stock. */
  readonly open: (
    input: Schema.Codec.Encoded<typeof OpenRecallInput>,
  ) => Effect.Effect<Recall, HoldFailure | Failure>
  /** The investigation found more. */
  readonly addLots: (
    input: Schema.Codec.Encoded<typeof AddRecallLotsInput>,
  ) => Effect.Effect<Recall, HoldFailure | RecallClosed | RecallNotFound | Failure>
  readonly list: (
    input: Schema.Codec.Encoded<typeof ListRecallsInput>,
  ) => Effect.Effect<ReadonlyArray<Recall>, Failure>
  readonly get: (
    input: Schema.Codec.Encoded<typeof RecallInput>,
  ) => Effect.Effect<RecallDetail, RecallNotFound | Failure>
  readonly recordContact: (
    input: Schema.Codec.Encoded<typeof RecordRecallContactInput>,
  ) => Effect.Effect<RecallContact, RecallClosed | RecallContactRefused | RecallNotFound | Failure>
  /** Ends it and keeps its report. The lots stay blocked until somebody releases them. */
  readonly close: (
    input: Schema.Codec.Encoded<typeof CloseRecallInput>,
  ) => Effect.Effect<RecallDetail, RecallClosed | RecallNotFound | RecallStillOpen | Failure>
}

export const RecallService = Context.Service<RecallService>("tumaata/RecallService")
