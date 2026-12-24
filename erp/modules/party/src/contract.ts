import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { DocumentLanguage, PartyAddress } from "./contact-book.ts"
import type { DatabaseFailure } from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import type { EventIdempotencyConflict } from "../../../../framework/modules/messaging/mod.ts"
import type {
  BranchAlreadyExists,
  ExternalIdentifierAlreadyAssigned,
  ExternalIdentifierInvalid,
  LegalEntityAlreadyExists,
  LegalEntityNotFound,
  OrganizationRequired,
  PartyNotFound,
  PartyRelationshipAlreadyExists,
  PartyRelationshipNotFound,
  PartyRelationshipRoleNotAssigned,
  PartyRepresentationAlreadyExists,
  PartyRepresentationNotFound,
  PartyRepresentationUserAccountNotFound,
  PartyRoleAlreadyAssigned,
} from "./errors.ts"

const NonBlankString = Schema.String.check(Schema.isPattern(/\S/))
const TrimmedNonBlankString = Schema.String.check(Schema.isPattern(/\S/), Schema.isTrimmed())

const UpperTrimmedNonBlankString = Schema.String.check(
  Schema.isPattern(/\S/),
  Schema.isTrimmed(),
  Schema.isUppercased(),
)

const Uuid = Schema.String.check(Schema.isUUID())

export const PartyKind = Schema.Literals(["person", "organization"])
export const PartyRole = Schema.Literals(["customer", "supplier", "employee", "partner"])

export const PartyRelationshipKind = Schema.Literals([
  "customer",
  "supplier",
  "employee",
  "partner",
])

export const Party = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  kind: PartyKind,
  name: TrimmedNonBlankString,
})

export const ExternalIdentifier = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  partyId: Uuid,
  provider: UpperTrimmedNonBlankString,
  scheme: UpperTrimmedNonBlankString,
  scope: TrimmedNonBlankString,
  legalEntityId: Schema.NullOr(Uuid),
  value: TrimmedNonBlankString,
})

export const LegalEntity = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  organizationId: Uuid,
})

export const Branch = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  legalEntityId: Uuid,
  name: TrimmedNonBlankString,
  timezone: Schema.NullOr(TrimmedNonBlankString),
  localTaxRegistration: Schema.NullOr(TrimmedNonBlankString),
  dedicatedJournalCode: Schema.NullOr(TrimmedNonBlankString),
})

export const PartyRepresentationKind = TrimmedNonBlankString

export const PartyRepresentation = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  userAccountId: Uuid,
  partyId: Uuid,
  kind: PartyRepresentationKind,
  active: Schema.Boolean,
})

export const PartyRelationship = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  partyId: Uuid,
  legalEntityId: Uuid,
  kind: PartyRelationshipKind,
  active: Schema.Boolean,
})

export const RelatedPartyPath = Schema.Struct({
  tenantId: Uuid,
  sourcePartyId: Uuid,
  targetPartyId: Uuid,
  legalEntityId: Uuid,
  relationshipId: Uuid,
  relationshipKind: PartyRelationshipKind,
  depth: Schema.Literal(2),
})

export type Party = Schema.Schema.Type<typeof Party>

export type ExternalIdentifier = Schema.Schema.Type<typeof ExternalIdentifier>

export type LegalEntity = Schema.Schema.Type<typeof LegalEntity>

export type Branch = Schema.Schema.Type<typeof Branch>

export type PartyRepresentation = Schema.Schema.Type<typeof PartyRepresentation>

export type PartyRelationship = Schema.Schema.Type<typeof PartyRelationship>

export type RelatedPartyPath = Schema.Schema.Type<typeof RelatedPartyPath>

export type PartyRepresentationKind = Schema.Schema.Type<typeof PartyRepresentationKind>

export type PartyRole = Schema.Schema.Type<typeof PartyRole>

export type PartyKind = Schema.Schema.Type<typeof PartyKind>

export type PartyRelationshipKind = Schema.Schema.Type<typeof PartyRelationshipKind>

export const PartyDirectoryEntry = Schema.Struct({
  party: Party,
  legalEntityId: Schema.NullOr(Uuid),
})

export const PartyDetail = Schema.Struct({
  party: Party,
  roles: Schema.Array(PartyRole),
  identifiers: Schema.Array(ExternalIdentifier),
  legalEntity: Schema.NullOr(LegalEntity),
  branches: Schema.Array(Branch),
  relationships: Schema.Array(PartyRelationship),
  representations: Schema.Array(PartyRepresentation),
})

export type PartyDirectoryEntry = Schema.Schema.Type<typeof PartyDirectoryEntry>

export type PartyDetail = Schema.Schema.Type<typeof PartyDetail>

const PartyLookupIds = Schema.Array(Uuid).check(Schema.isMaxLength(100))

/** Asks for the names of parties by their own id, or by the id of a relationship with them. */
export const PartyNamesInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  partyIds: PartyLookupIds,
  relationshipIds: PartyLookupIds,
})

/** Relationships of one kind whose party is found by the start of the words of its name. */
export const SearchRelationshipsInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  kind: PartyRelationship.fields.kind,
  search: TrimmedNonBlankString,
})

/** Only what the tenant has; an unknown id is left out. */
export const PartyNames = Schema.Struct({
  parties: Schema.Array(Schema.Struct({ partyId: Uuid, name: Schema.String })),
  relationships: Schema.Array(
    Schema.Struct({
      relationshipId: Uuid,
      partyId: Uuid,
      name: Schema.String,
      legalEntityId: Uuid,
    }),
  ),
})

export type PartyNames = Schema.Schema.Type<typeof PartyNames>

export const ListPartiesInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  search: Schema.optionalKey(TrimmedNonBlankString),
  kind: Schema.optionalKey(PartyKind),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
})

export const GetPartyDetailInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  partyId: Uuid,
})

export const GetLegalEntityInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  legalEntityId: Uuid,
})

export const LockDocumentPartiesInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  legalEntityId: Uuid,
  counterpartyId: Uuid,
  includeBillingAddress: Schema.optionalKey(Schema.Boolean),
  /** Also what identifies both parties on a document: their billing addresses and identifiers. */
  includeIdentity: Schema.optionalKey(Schema.Boolean),
})

export const DocumentBillingAddress = Schema.Struct({
  id: PartyAddress.fields.id,
  line1: PartyAddress.fields.line1,
  line2: PartyAddress.fields.line2,
  city: PartyAddress.fields.city,
  region: PartyAddress.fields.region,
  postalCode: PartyAddress.fields.postalCode,
  countryCode: PartyAddress.fields.countryCode,
})

/** What identifies a party on a document besides its name. */
export const DocumentPartyIdentity = Schema.Struct({
  /** The primary billing address, or null when Party records none. */
  billingAddress: Schema.NullOr(DocumentBillingAddress),
  identifiers: Schema.Array(
    Schema.Struct({
      provider: ExternalIdentifier.fields.provider,
      scheme: ExternalIdentifier.fields.scheme,
      scope: ExternalIdentifier.fields.scope,
      /** The legal entity that uses it, or null when every one does. */
      legalEntityId: ExternalIdentifier.fields.legalEntityId,
      value: ExternalIdentifier.fields.value,
    }),
  ),
})

export type DocumentPartyIdentity = Schema.Schema.Type<typeof DocumentPartyIdentity>

export const DocumentParties = Schema.Struct({
  issuer: Party,
  counterparty: Party,
  /** The language the counterparty wants its documents in, when Party records one. */
  documentLanguage: Schema.NullOr(DocumentLanguage),
  billingAddress: Schema.optionalKey(Schema.NullOr(DocumentBillingAddress)),
  identity: Schema.optionalKey(
    Schema.Struct({ issuer: DocumentPartyIdentity, counterparty: DocumentPartyIdentity }),
  ),
})

export type DocumentParties = Schema.Schema.Type<typeof DocumentParties>

export const CreatePartyInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  kind: PartyKind,
  name: NonBlankString,
})

export const AssignPartyRoleInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  partyId: Uuid,
  role: PartyRole,
})

export const CreatePartyRelationshipInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  partyId: Uuid,
  legalEntityId: Uuid,
  kind: PartyRelationshipKind,
})

export const GetPartyRelationshipInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  relationshipId: Uuid,
})

export const FindRelatedPartyPathsInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  sourcePartyId: Uuid,
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
})

export const AttachExternalIdentifierInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  partyId: Uuid,
  provider: NonBlankString,
  scheme: NonBlankString,
  scope: NonBlankString,
  legalEntityId: Schema.optionalKey(Uuid),
  value: NonBlankString,
})

export const CreateLegalEntityInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  organizationId: Uuid,
})

export const CreateBranchInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  legalEntityId: Uuid,
  name: NonBlankString,
  timezone: Schema.optionalKey(NonBlankString),
  localTaxRegistration: Schema.optionalKey(NonBlankString),
  dedicatedJournalCode: Schema.optionalKey(NonBlankString),
})

export const CreatePartyRepresentationInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  userAccountId: Uuid,
  partyId: Uuid,
  kind: PartyRepresentationKind,
})

export const SetPartyRepresentationActiveInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  representationId: Uuid,
  active: Schema.Boolean,
})

export interface PartyService {
  readonly list: (
    input: Schema.Codec.Encoded<typeof ListPartiesInput>,
  ) => Effect.Effect<
    ReadonlyArray<PartyDirectoryEntry>,
    AuthorizationDenied | DatabaseFailure | Schema.SchemaError
  >
  readonly findNames: (
    input: Schema.Codec.Encoded<typeof PartyNamesInput>,
  ) => Effect.Effect<PartyNames, AuthorizationDenied | DatabaseFailure | Schema.SchemaError>
  /** Ids for the owner of a role to narrow its own list by; at most 1,000, in order of the name. */
  readonly searchRelationships: (
    input: Schema.Codec.Encoded<typeof SearchRelationshipsInput>,
  ) => Effect.Effect<
    ReadonlyArray<string>,
    AuthorizationDenied | DatabaseFailure | Schema.SchemaError
  >
  readonly getDetail: (
    input: Schema.Codec.Encoded<typeof GetPartyDetailInput>,
  ) => Effect.Effect<
    PartyDetail,
    PartyNotFound | AuthorizationDenied | DatabaseFailure | Schema.SchemaError
  >
  readonly getLegalEntity: (
    input: Schema.Codec.Encoded<typeof GetLegalEntityInput>,
  ) => Effect.Effect<
    LegalEntity,
    LegalEntityNotFound | AuthorizationDenied | DatabaseFailure | Schema.SchemaError
  >
  /** Call in the same Database transaction as the snapshot write to retain the locks. */
  readonly lockDocumentParties: (
    input: Schema.Codec.Encoded<typeof LockDocumentPartiesInput>,
  ) => Effect.Effect<
    DocumentParties,
    LegalEntityNotFound | PartyNotFound | AuthorizationDenied | DatabaseFailure | Schema.SchemaError
  >
  readonly create: (
    input: Schema.Codec.Encoded<typeof CreatePartyInput>,
  ) => Effect.Effect<
    Party,
    AuthorizationDenied | DatabaseFailure | EventIdempotencyConflict | Schema.SchemaError
  >
  readonly createLegalEntity: (
    input: Schema.Codec.Encoded<typeof CreateLegalEntityInput>,
  ) => Effect.Effect<
    LegalEntity,
    | PartyNotFound
    | OrganizationRequired
    | LegalEntityAlreadyExists
    | AuthorizationDenied
    | DatabaseFailure
    | Schema.SchemaError
  >
  readonly createBranch: (
    input: Schema.Codec.Encoded<typeof CreateBranchInput>,
  ) => Effect.Effect<
    Branch,
    | LegalEntityNotFound
    | BranchAlreadyExists
    | AuthorizationDenied
    | DatabaseFailure
    | Schema.SchemaError
  >
  readonly createPartyRepresentation: (
    input: Schema.Codec.Encoded<typeof CreatePartyRepresentationInput>,
  ) => Effect.Effect<
    PartyRepresentation,
    | PartyRepresentationUserAccountNotFound
    | PartyRepresentationAlreadyExists
    | PartyNotFound
    | AuthorizationDenied
    | DatabaseFailure
    | Schema.SchemaError
  >
  readonly setPartyRepresentationActive: (
    input: Schema.Codec.Encoded<typeof SetPartyRepresentationActiveInput>,
  ) => Effect.Effect<
    PartyRepresentation,
    PartyRepresentationNotFound | AuthorizationDenied | DatabaseFailure | Schema.SchemaError
  >
  readonly assignRole: (
    input: Schema.Codec.Encoded<typeof AssignPartyRoleInput>,
  ) => Effect.Effect<
    void,
    | PartyNotFound
    | PartyRoleAlreadyAssigned
    | AuthorizationDenied
    | DatabaseFailure
    | Schema.SchemaError
  >
  readonly createRelationship: (
    input: Schema.Codec.Encoded<typeof CreatePartyRelationshipInput>,
  ) => Effect.Effect<
    PartyRelationship,
    | LegalEntityNotFound
    | PartyNotFound
    | PartyRelationshipAlreadyExists
    | PartyRelationshipRoleNotAssigned
    | AuthorizationDenied
    | DatabaseFailure
    | Schema.SchemaError
  >
  readonly getRelationship: (
    input: Schema.Codec.Encoded<typeof GetPartyRelationshipInput>,
  ) => Effect.Effect<
    PartyRelationship,
    PartyRelationshipNotFound | AuthorizationDenied | DatabaseFailure | Schema.SchemaError
  >
  readonly findRelatedPartyPaths: (
    input: Schema.Codec.Encoded<typeof FindRelatedPartyPathsInput>,
  ) => Effect.Effect<
    ReadonlyArray<RelatedPartyPath>,
    AuthorizationDenied | DatabaseFailure | Schema.SchemaError
  >
  readonly attachIdentifier: (
    input: Schema.Codec.Encoded<typeof AttachExternalIdentifierInput>,
  ) => Effect.Effect<
    ExternalIdentifier,
    | LegalEntityNotFound
    | PartyNotFound
    | ExternalIdentifierAlreadyAssigned
    | ExternalIdentifierInvalid
    | AuthorizationDenied
    | DatabaseFailure
    | Schema.SchemaError
  >
}

export const PartyService = Context.Service<PartyService>("tumaata/PartyService")
