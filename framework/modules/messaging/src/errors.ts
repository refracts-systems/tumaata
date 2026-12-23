import * as Schema from "effect/Schema"
import { AppendEventInput } from "./contract.ts"

export class EventIdempotencyConflict extends Schema.TaggedError<EventIdempotencyConflict>()(
  "EventIdempotencyConflict",
  {
    tenantId: AppendEventInput.fields.tenantId,
    eventId: AppendEventInput.fields.eventId,
    eventType: AppendEventInput.fields.eventType,
    eventVersion: AppendEventInput.fields.eventVersion,
    idempotencyKey: AppendEventInput.fields.idempotencyKey,
  },
) {}

/** PgQue's position comes from a server with higher transaction ids, as after a logical restore. */
export class EventDeliveryStateAhead extends Schema.TaggedError<EventDeliveryStateAhead>()(
  "EventDeliveryStateAhead",
  { queue: Schema.String },
) {
  override get message() {
    return "PgQue must be rebuilt before use; see docs/operations/event-delivery.md."
  }
}
