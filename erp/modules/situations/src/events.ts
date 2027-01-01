import * as Schema from "effect/Schema"

import { defineEventCatalogEntry } from "../../../../framework/modules/module/mod.ts"

const Uuid = Schema.String.check(Schema.isUUID())

export const SituationEventPayload = Schema.Struct({
  situationId: Uuid,
  type: Schema.String,
  severity: Schema.Literals(["low", "medium", "high"]),
  escalationLevel: Schema.Int,
  /** The entity whose people are told; absent for a situation of the whole tenant. */
  legalEntityId: Schema.optionalKey(Uuid),
})

const situationEvent = (
  name: "opened" | "raised" | "escalated" | "returned" | "resolved",
  description: string,
) =>
  defineEventCatalogEntry({
    kind: "DomainEvent",
    id: `situations.situation.${name}`,
    version: 1,
    owningDomain: "situations",
    title: `Situation ${name}`,
    description,
    stability: "PUBLIC",
    compatibilityRange: { minimumVersion: 1, maximumVersion: 1 },
    payloadSchema: SituationEventPayload,
    scope: ["tenant"],
    aggregateType: "situations.situation",
    correlationFields: ["situationId"],
    filterableFields: ["situationId"],
    occurredAtSemantics: "owner_commit_time",
    deliveryExpectation: "at_least_once",
    sensitivity: "business_internal_minimized",
  })

export const SituationOpenedEvent = situationEvent(
  "opened",
  "A situation needing a person was opened.",
)

export const SituationRaisedEvent = situationEvent(
  "raised",
  "An open situation became more severe.",
)

export const SituationEscalatedEvent = situationEvent(
  "escalated",
  "An untaken situation was escalated to the next role.",
)

export const SituationReturnedEvent = situationEvent(
  "returned",
  "The owner of a situation can no longer own it, so it waits for somebody again.",
)

export const SituationResolvedEvent = situationEvent(
  "resolved",
  "The cause of a situation is gone, so it was resolved.",
)

export const SituationsTypedEventCatalog = [
  SituationOpenedEvent,
  SituationRaisedEvent,
  SituationEscalatedEvent,
  SituationReturnedEvent,
  SituationResolvedEvent,
] as const
