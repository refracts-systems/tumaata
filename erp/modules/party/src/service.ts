import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { Database, uuidv7 } from "../../../../framework/foundation/mod.ts"
import { AuthorizationService } from "../../../../framework/modules/authorization/mod.ts"
import { PartyCapabilities } from "./capabilities.ts"
import { ExternalIdentifierInvalid } from "./errors.ts"
import { IdentifierSchemes } from "./identifier-schemes.ts"
import {
  AssignPartyRoleInput,
  AttachExternalIdentifierInput,
  CreateBranchInput,
  CreateLegalEntityInput,
  CreatePartyInput,
  CreatePartyRelationshipInput,
  CreatePartyRepresentationInput,
  FindRelatedPartyPathsInput,
  GetLegalEntityInput,
  GetPartyDetailInput,
  GetPartyRelationshipInput,
  ListPartiesInput,
  PartyNamesInput,
  SearchRelationshipsInput,
  LockDocumentPartiesInput,
  PartyService,
  SetPartyRepresentationActiveInput,
} from "./contract.ts"
import { PartyCreatedEvent, PartyCreatedEventPayload, PartyEventPublisher } from "./events.ts"
import type { PartyStore } from "./store.ts"

export const makePartyServiceFromStore = <R>(
  store: Effect.Effect<PartyStore, never, R>,
): Effect.Effect<
  PartyService,
  never,
  R | import("../../../../framework/modules/authorization/mod.ts").AuthorizationService
> =>
  Effect.gen(function* () {
    const partyStore = yield* store
    const authorization = yield* AuthorizationService
    const databaseOption = yield* Effect.serviceOption(Database)
    const publisherOption = yield* Effect.serviceOption(PartyEventPublisher)
    const schemesOption = yield* Effect.serviceOption(IdentifierSchemes)

    const list = Effect.fn("PartyService.list")(function* (
      input: Schema.Codec.Encoded<typeof ListPartiesInput>,
    ) {
      const decoded = yield* Schema.decodeUnknownEffect(ListPartiesInput)(input)
      yield* authorization.authorize({
        principal: decoded.principal,
        tenantId: decoded.tenantId,
        capability: PartyCapabilities.partyRead,
      })

      return yield* partyStore.list(
        decoded.tenantId,
        decoded.search ?? null,
        decoded.kind ?? null,
        decoded.limit ?? 200,
      )
    })

    const findNames = Effect.fn("PartyService.findNames")(function* (
      input: Schema.Codec.Encoded<typeof PartyNamesInput>,
    ) {
      const decoded = yield* Schema.decodeUnknownEffect(PartyNamesInput)(input)
      yield* authorization.authorize({
        principal: decoded.principal,
        tenantId: decoded.tenantId,
        capability: PartyCapabilities.partyRead,
      })

      return yield* partyStore.findNames(
        decoded.tenantId,
        decoded.partyIds,
        decoded.relationshipIds,
      )
    })

    const searchRelationships = Effect.fn("PartyService.searchRelationships")(function* (
      input: Schema.Codec.Encoded<typeof SearchRelationshipsInput>,
    ) {
      const { principal, tenantId, kind, search } =
        yield* Schema.decodeUnknownEffect(SearchRelationshipsInput)(input)

      yield* authorization.authorize({
        principal,
        tenantId,
        capability: PartyCapabilities.partyRelationshipRead,
      })

      return yield* partyStore.searchRelationships(tenantId, kind, search, 1_000)
    })

    const getDetail = Effect.fn("PartyService.getDetail")(function* (
      input: Schema.Codec.Encoded<typeof GetPartyDetailInput>,
    ) {
      const decoded = yield* Schema.decodeUnknownEffect(GetPartyDetailInput)(input)
      yield* authorization.authorize({
        principal: decoded.principal,
        tenantId: decoded.tenantId,
        capability: PartyCapabilities.partyRead,
      })

      return yield* partyStore.getDetail(decoded.tenantId, decoded.partyId)
    })

    const create = Effect.fn("PartyService.create")(function* (
      input: Schema.Codec.Encoded<typeof CreatePartyInput>,
    ) {
      const decoded = yield* Schema.decodeUnknownEffect(CreatePartyInput)(input)
      yield* authorization.authorize({
        principal: decoded.principal,
        tenantId: decoded.tenantId,
        capability: PartyCapabilities.partyCreate,
      })

      const createAndPublish = Effect.gen(function* () {
        const party = yield* partyStore.create(decoded.tenantId, decoded.kind, decoded.name.trim())

        if (Option.isNone(publisherOption)) return party

        const payload = yield* Schema.decodeUnknownEffect(PartyCreatedEventPayload)({
          partyId: party.id,
          kind: party.kind,
        })

        yield* publisherOption.value.append({
          eventId: uuidv7(),
          eventType: PartyCreatedEvent.id,
          eventVersion: PartyCreatedEvent.version,
          tenantId: decoded.tenantId,
          aggregateType: PartyCreatedEvent.aggregateType,
          aggregateId: party.id,
          commandId: `party.create:${party.id}`,
          correlationId: `party:${party.id}`,
          causationId: null,
          idempotencyKey: `party.created:${party.id}`,
          actorPrincipalId: decoded.principal.userAccountId,
          occurredAt: new Date().toISOString(),
          payload,
        })

        return party
      })

      return Option.isSome(databaseOption)
        ? yield* databaseOption.value.withTransaction(createAndPublish, "party.create.atomic")
        : yield* createAndPublish
    })

    const getLegalEntity = Effect.fn("PartyService.getLegalEntity")(function* (
      input: Schema.Codec.Encoded<typeof GetLegalEntityInput>,
    ) {
      const decoded = yield* Schema.decodeUnknownEffect(GetLegalEntityInput)(input)
      yield* authorization.authorize({
        principal: decoded.principal,
        tenantId: decoded.tenantId,
        capability: PartyCapabilities.partyRead,
      })

      return yield* partyStore.getLegalEntity(decoded.tenantId, decoded.legalEntityId)
    })

    const lockDocumentParties = Effect.fn("PartyService.lockDocumentParties")(function* (
      input: Schema.Codec.Encoded<typeof LockDocumentPartiesInput>,
    ) {
      const decoded = yield* Schema.decodeUnknownEffect(LockDocumentPartiesInput)(input)
      yield* authorization.authorize({
        principal: decoded.principal,
        tenantId: decoded.tenantId,
        capability: PartyCapabilities.partyRead,
      })

      return yield* partyStore.lockDocumentParties(
        decoded.tenantId,
        decoded.legalEntityId,
        decoded.counterpartyId,
        {
          billingAddress: decoded.includeBillingAddress === true,
          identity: decoded.includeIdentity === true,
        },
      )
    })

    const createLegalEntity = Effect.fn("PartyService.createLegalEntity")(function* (
      input: Schema.Codec.Encoded<typeof CreateLegalEntityInput>,
    ) {
      const decoded = yield* Schema.decodeUnknownEffect(CreateLegalEntityInput)(input)
      yield* authorization.authorize({
        principal: decoded.principal,
        tenantId: decoded.tenantId,
        capability: PartyCapabilities.legalEntityCreate,
      })

      return yield* partyStore.createLegalEntity(decoded.tenantId, decoded.organizationId)
    })

    const createBranch = Effect.fn("PartyService.createBranch")(function* (
      input: Schema.Codec.Encoded<typeof CreateBranchInput>,
    ) {
      const decoded = yield* Schema.decodeUnknownEffect(CreateBranchInput)(input)
      yield* authorization.authorize({
        principal: decoded.principal,
        tenantId: decoded.tenantId,
        capability: PartyCapabilities.branchCreate,
      })

      return yield* partyStore.createBranch(
        decoded.tenantId,
        decoded.legalEntityId,
        decoded.name.trim(),
        decoded.timezone?.trim() ?? null,
        decoded.localTaxRegistration?.trim() ?? null,
        decoded.dedicatedJournalCode?.trim() ?? null,
      )
    })

    const createPartyRepresentation = Effect.fn("PartyService.createPartyRepresentation")(
      function* (input: Schema.Codec.Encoded<typeof CreatePartyRepresentationInput>) {
        const decoded = yield* Schema.decodeUnknownEffect(CreatePartyRepresentationInput)(input)
        yield* authorization.authorize({
          principal: decoded.principal,
          tenantId: decoded.tenantId,
          capability: PartyCapabilities.partyRepresentationCreate,
        })

        return yield* partyStore.createPartyRepresentation(
          decoded.tenantId,
          decoded.userAccountId,
          decoded.partyId,
          decoded.kind.trim(),
        )
      },
    )

    const setPartyRepresentationActive = Effect.fn("PartyService.setPartyRepresentationActive")(
      function* (input: Schema.Codec.Encoded<typeof SetPartyRepresentationActiveInput>) {
        const decoded = yield* Schema.decodeUnknownEffect(SetPartyRepresentationActiveInput)(input)
        yield* authorization.authorize({
          principal: decoded.principal,
          tenantId: decoded.tenantId,
          capability: decoded.active
            ? PartyCapabilities.partyRepresentationActivate
            : PartyCapabilities.partyRepresentationDeactivate,
        })

        return yield* partyStore.setPartyRepresentationActive(
          decoded.tenantId,
          decoded.representationId,
          decoded.active,
        )
      },
    )

    const assignRole = Effect.fn("PartyService.assignRole")(function* (
      input: Schema.Codec.Encoded<typeof AssignPartyRoleInput>,
    ) {
      const decoded = yield* Schema.decodeUnknownEffect(AssignPartyRoleInput)(input)
      yield* authorization.authorize({
        principal: decoded.principal,
        tenantId: decoded.tenantId,
        capability: PartyCapabilities.partyRoleAssign,
      })

      return yield* partyStore.assignRole(decoded.tenantId, decoded.partyId, decoded.role)
    })

    const createRelationship = Effect.fn("PartyService.createRelationship")(function* (
      input: Schema.Codec.Encoded<typeof CreatePartyRelationshipInput>,
    ) {
      const decoded = yield* Schema.decodeUnknownEffect(CreatePartyRelationshipInput)(input)
      yield* authorization.authorize({
        principal: decoded.principal,
        tenantId: decoded.tenantId,
        capability: PartyCapabilities.partyRelationshipCreate,
      })

      return yield* partyStore.createRelationship(
        decoded.tenantId,
        decoded.partyId,
        decoded.legalEntityId,
        decoded.kind,
      )
    })

    const getRelationship = Effect.fn("PartyService.getRelationship")(function* (
      input: Schema.Codec.Encoded<typeof GetPartyRelationshipInput>,
    ) {
      const decoded = yield* Schema.decodeUnknownEffect(GetPartyRelationshipInput)(input)
      yield* authorization.authorize({
        principal: decoded.principal,
        tenantId: decoded.tenantId,
        capability: PartyCapabilities.partyRelationshipRead,
      })

      return yield* partyStore.getRelationship(decoded.tenantId, decoded.relationshipId)
    })

    const findRelatedPartyPaths = Effect.fn("PartyService.findRelatedPartyPaths")(function* (
      input: Schema.Codec.Encoded<typeof FindRelatedPartyPathsInput>,
    ) {
      const decoded = yield* Schema.decodeUnknownEffect(FindRelatedPartyPathsInput)(input)
      yield* authorization.authorize({
        principal: decoded.principal,
        tenantId: decoded.tenantId,
        capability: PartyCapabilities.partyRelationshipRead,
      })

      return yield* partyStore.findRelatedPartyPaths(
        decoded.tenantId,
        decoded.sourcePartyId,
        decoded.limit ?? 100,
      )
    })

    const attachIdentifier = Effect.fn("PartyService.attachIdentifier")(function* (
      input: Schema.Codec.Encoded<typeof AttachExternalIdentifierInput>,
    ) {
      const decoded = yield* Schema.decodeUnknownEffect(AttachExternalIdentifierInput)(input)
      yield* authorization.authorize({
        principal: decoded.principal,
        tenantId: decoded.tenantId,
        capability: PartyCapabilities.partyIdentifierAttach,
      })

      const provider = decoded.provider.trim().toUpperCase()
      const scheme = decoded.scheme.trim().toUpperCase()
      const value = decoded.value.trim()

      const reason = Option.getOrUndefined(
        Option.flatMap(schemesOption, (schemes) =>
          Option.fromNullishOr(schemes.rejection({ provider, scheme, value })),
        ),
      )

      if (reason !== undefined) {
        return yield* Effect.fail(
          new ExternalIdentifierInvalid({ tenantId: decoded.tenantId, provider, scheme, reason }),
        )
      }

      return yield* partyStore.attachIdentifier(
        decoded.tenantId,
        decoded.partyId,
        provider,
        scheme,
        decoded.scope.trim(),
        decoded.legalEntityId ?? null,
        value,
      )
    })

    return {
      list,
      findNames,
      searchRelationships,
      getDetail,
      getLegalEntity,
      lockDocumentParties,
      create,
      createLegalEntity,
      createBranch,
      createPartyRepresentation,
      setPartyRepresentationActive,
      assignRole,
      createRelationship,
      getRelationship,
      findRelatedPartyPaths,
      attachIdentifier,
    } satisfies PartyService
  })
