import * as Schema from "effect/Schema"
import type { DatabaseFailure } from "../../../../framework/foundation/mod.ts"
import { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import type { PartyRelationshipKind, PartyRepresentationKind, PartyRole } from "./contract.ts"

const Uuid = Schema.String.check(Schema.isUUID())

export class PartyNotFound extends Schema.TaggedError<PartyNotFound>()("PartyNotFound", {
  tenantId: Uuid,
  partyId: Uuid,
}) {}

export class PartyRoleAlreadyAssigned extends Schema.TaggedError<PartyRoleAlreadyAssigned>()(
  "PartyRoleAlreadyAssigned",
  {
    tenantId: Uuid,
    partyId: Uuid,
    role: Schema.Literals(["customer", "supplier", "employee", "partner"]),
  },
) {}

export class PartyRelationshipAlreadyExists extends Schema.TaggedError<PartyRelationshipAlreadyExists>()(
  "PartyRelationshipAlreadyExists",
  {
    tenantId: Uuid,
    partyId: Uuid,
    legalEntityId: Uuid,
    kind: Schema.Literals(["customer", "supplier", "employee", "partner"]),
  },
) {}

export class PartyRelationshipRoleNotAssigned extends Schema.TaggedError<PartyRelationshipRoleNotAssigned>()(
  "PartyRelationshipRoleNotAssigned",
  {
    tenantId: Uuid,
    partyId: Uuid,
    kind: Schema.Literals(["customer", "supplier", "employee", "partner"]),
  },
) {}

export class PartyRelationshipNotFound extends Schema.TaggedError<PartyRelationshipNotFound>()(
  "PartyRelationshipNotFound",
  { tenantId: Uuid, relationshipId: Uuid },
) {}

export class ExternalIdentifierAlreadyAssigned extends Schema.TaggedError<ExternalIdentifierAlreadyAssigned>()(
  "ExternalIdentifierAlreadyAssigned",
  {
    tenantId: Uuid,
    provider: Schema.String,
    scheme: Schema.String,
    scope: Schema.String,
    legalEntityId: Schema.NullOr(Uuid),
    value: Schema.String,
  },
) {}

/** An installed localization rejected the identifier's value for its scheme (ADR-0111). */
export class ExternalIdentifierInvalid extends Schema.TaggedError<ExternalIdentifierInvalid>()(
  "ExternalIdentifierInvalid",
  { tenantId: Uuid, provider: Schema.String, scheme: Schema.String, reason: Schema.String },
) {}

export class OrganizationRequired extends Schema.TaggedError<OrganizationRequired>()(
  "OrganizationRequired",
  { tenantId: Uuid, partyId: Uuid },
) {}

export class LegalEntityAlreadyExists extends Schema.TaggedError<LegalEntityAlreadyExists>()(
  "LegalEntityAlreadyExists",
  { tenantId: Uuid, organizationId: Uuid },
) {}

/** White words on this color, or words in it on paper, cannot be read (ADR-0271). */
export class DocumentColorTooPale extends Schema.TaggedError<DocumentColorTooPale>()(
  "DocumentColorTooPale",
  { tenantId: Uuid, legalEntityId: Uuid, color: Schema.String },
) {}

export class LegalEntityNotFound extends Schema.TaggedError<LegalEntityNotFound>()(
  "LegalEntityNotFound",
  { tenantId: Uuid, legalEntityId: Uuid },
) {}

export class BranchAlreadyExists extends Schema.TaggedError<BranchAlreadyExists>()(
  "BranchAlreadyExists",
  { tenantId: Uuid, legalEntityId: Uuid, name: Schema.String },
) {}

export class PartyRepresentationUserAccountNotFound extends Schema.TaggedError<PartyRepresentationUserAccountNotFound>()(
  "PartyRepresentationUserAccountNotFound",
  { tenantId: Uuid, userAccountId: Uuid },
) {}

export class PartyRepresentationAlreadyExists extends Schema.TaggedError<PartyRepresentationAlreadyExists>()(
  "PartyRepresentationAlreadyExists",
  {
    tenantId: Uuid,
    userAccountId: Uuid,
    partyId: Uuid,
    kind: Schema.String,
  },
) {}

export class PartyRepresentationNotFound extends Schema.TaggedError<PartyRepresentationNotFound>()(
  "PartyRepresentationNotFound",
  { tenantId: Uuid, representationId: Uuid },
) {}

export type PartyFailure =
  | AuthorizationDenied
  | DatabaseFailure
  | Schema.SchemaError
  | PartyNotFound
  | PartyRoleAlreadyAssigned
  | PartyRelationshipAlreadyExists
  | PartyRelationshipRoleNotAssigned
  | PartyRelationshipNotFound
  | ExternalIdentifierAlreadyAssigned
  | ExternalIdentifierInvalid
  | OrganizationRequired
  | LegalEntityAlreadyExists
  | LegalEntityNotFound
  | BranchAlreadyExists
  | PartyRepresentationUserAccountNotFound
  | PartyRepresentationAlreadyExists
  | PartyRepresentationNotFound

export type { PartyRelationshipKind, PartyRepresentationKind, PartyRole }

/** The party already has a primary address for the purpose, and the caller asked to keep it. */
export class PartyPrimaryAddressExists extends Schema.TaggedError<PartyPrimaryAddressExists>()(
  "PartyPrimaryAddressExists",
  { tenantId: Uuid, partyId: Uuid, purpose: Schema.String },
) {}

export class PartyBankAccountAlreadyExists extends Schema.TaggedError<PartyBankAccountAlreadyExists>()(
  "PartyBankAccountAlreadyExists",
  { tenantId: Uuid, partyId: Uuid, bankName: Schema.String, accountNumber: Schema.String },
) {}

export class PartyBankAccountNotFound extends Schema.TaggedError<PartyBankAccountNotFound>()(
  "PartyBankAccountNotFound",
  { tenantId: Uuid, partyId: Uuid, bankAccountId: Uuid },
) {}

/** Whoever entered an account cannot be the second person who compares it. */
export class PartyBankAccountEnteredBySelf extends Schema.TaggedError<PartyBankAccountEnteredBySelf>()(
  "PartyBankAccountEnteredBySelf",
  { tenantId: Uuid, partyId: Uuid, bankAccountId: Uuid },
) {}

export class BranchNotFound extends Schema.TaggedError<BranchNotFound>()("BranchNotFound", {
  tenantId: Uuid,
  branchId: Uuid,
}) {}

export class RegisteredPlaceNotFound extends Schema.TaggedError<RegisteredPlaceNotFound>()(
  "RegisteredPlaceNotFound",
  { tenantId: Uuid, placeId: Uuid },
) {}

/** The number does not follow the rule of its scheme, or the place already ended otherwise. */
export class RegisteredPlaceInvalid extends Schema.TaggedError<RegisteredPlaceInvalid>()(
  "RegisteredPlaceInvalid",
  { tenantId: Uuid, reason: Schema.String },
) {}

export class RegisteredPlaceNumberTaken extends Schema.TaggedError<RegisteredPlaceNumberTaken>()(
  "RegisteredPlaceNumberTaken",
  { tenantId: Uuid, scheme: Schema.String, value: Schema.String },
) {}
