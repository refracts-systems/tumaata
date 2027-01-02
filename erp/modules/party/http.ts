// HTTP adapter for this module (ADR-0094). Only the composition root imports this file.
import * as Effect from "effect/Effect"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiGroup from "effect/http-api/HttpApiGroup"
import * as HttpApiSchema from "effect/http-api/HttpApiSchema"
import * as Schema from "effect/Schema"

import {
  documentListEndpoints,
  documentListOperations,
} from "../../../framework/modules/list-filters/mod.ts"
import {
  ApiErrors as errors,
  BaseApiErrorPolicy,
  BearerAuth,
  ForPeople,
  NeedsStepUp,
  CurrentPrincipal,
  NonEmptyString,
  ShortString,
  TenantHeaders as tenantHeaders,
  Uuid,
  apiErrorMapping,
  moduleApi,
} from "../../../framework/modules/http/mod.ts"
import {
  Branch,
  ExternalIdentifier,
  LegalEntity,
  Party,
  PartyDetail,
  PartyDirectoryEntry,
  PartyKind,
  PartyRelationship,
  PartyRelationshipKind,
  PartyRepresentation,
  PartyRepresentationKind,
  PartyRole,
  PartyService,
  RelatedPartyPath,
  AddressPurpose,
  PartyAddress,
  PartyBankAccount,
  PartyContact,
  PartyContactBook,
  PartyContactService,
  PartyDocumentPreferences,
  OrgUnit,
  OrgUnitKind,
  OrgUnitService,
  DocumentColor,
  DocumentColorService,
  LegalEntityDay,
  LegalEntityDayService,
  RegisteredPlace,
  RegisteredPlaceService,
  SupplierList,
  SupplierPage,
} from "./mod.ts"

const CreatedParty = Party.pipe(HttpApiSchema.status(201))
const CreatedLegalEntity = LegalEntity.pipe(HttpApiSchema.status(201))
const CreatedBranch = Branch.pipe(HttpApiSchema.status(201))
const CreatedExternalIdentifier = ExternalIdentifier.pipe(HttpApiSchema.status(201))
const CreatedPartyRelationship = PartyRelationship.pipe(HttpApiSchema.status(201))
const CreatedPartyRepresentation = PartyRepresentation.pipe(HttpApiSchema.status(201))

export const PartyHttpGroup = HttpApiGroup.make("Parties").add(
  ...documentListEndpoints(
    { one: "Supplier", many: "Suppliers", page: SupplierPage },
    "/supplier-list",
  ),
  HttpApiEndpoint.get("list", "/parties", {
    headers: tenantHeaders,
    query: {
      search: Schema.optionalKey(ShortString),
      kind: Schema.optionalKey(PartyKind),
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
        ),
      ),
    },
    success: Schema.Array(PartyDirectoryEntry),
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.get("get", "/parties/:id", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: PartyDetail,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.post("create", "/parties", {
    headers: tenantHeaders,
    payload: Schema.Struct({ kind: PartyKind, name: ShortString }),
    success: CreatedParty,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.post("createLegalEntity", "/parties/:id/legal-entity", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: CreatedLegalEntity,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("createBranch", "/legal-entities/:id/branches", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      name: ShortString,
      timezone: Schema.optionalKey(ShortString),
      localTaxRegistration: Schema.optionalKey(ShortString),
      dedicatedJournalCode: Schema.optionalKey(ShortString),
    }),
    success: CreatedBranch,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("assignRole", "/parties/:id/roles", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ role: PartyRole }),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("attachIdentifier", "/parties/:id/identifiers", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      provider: ShortString,
      scheme: ShortString,
      scope: ShortString,
      legalEntityId: Schema.optionalKey(Uuid),
      value: NonEmptyString,
    }),
    success: CreatedExternalIdentifier,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("createRelationship", "/parties/:id/relationships", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      legalEntityId: Uuid,
      kind: PartyRelationshipKind,
    }),
    success: CreatedPartyRelationship,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("createRepresentation", "/parties/:id/representations", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      userAccountId: Uuid,
      kind: PartyRepresentationKind,
    }),
    success: CreatedPartyRepresentation,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.patch("setRepresentationActive", "/party-representations/:id", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ active: Schema.Boolean }),
    success: PartyRepresentation,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("findRelatedPartyPaths", "/parties/:id/related-paths", {
    params: { id: Uuid },
    headers: tenantHeaders,
    query: {
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
        ),
      ),
    },
    success: Schema.Array(RelatedPartyPath),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getContactBook", "/parties/:id/contact-book", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: PartyContactBook,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.post("addAddress", "/parties/:id/addresses", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      purpose: AddressPurpose,
      line1: ShortString,
      line2: Schema.optionalKey(ShortString),
      city: ShortString,
      region: Schema.optionalKey(ShortString),
      postalCode: Schema.optionalKey(ShortString),
      countryCode: PartyAddress.fields.countryCode,
      primary: Schema.optionalKey(Schema.Boolean),
    }),
    success: PartyAddress.pipe(HttpApiSchema.status(201)),
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.put("setDocumentPreferences", "/parties/:id/document-preferences", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: PartyDocumentPreferences,
    success: PartyDocumentPreferences,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("addContact", "/parties/:id/contacts", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      name: ShortString,
      jobTitle: Schema.optionalKey(ShortString),
      email: Schema.optionalKey(ShortString),
      phone: Schema.optionalKey(ShortString),
    }),
    success: PartyContact.pipe(HttpApiSchema.status(201)),
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.post("addBankAccount", "/parties/:id/bank-accounts", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      bankName: ShortString,
      accountNumber: ShortString,
      accountHolder: ShortString,
      currency: PartyBankAccount.fields.currency,
    }),
    success: PartyBankAccount.pipe(HttpApiSchema.status(201)),
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
  HttpApiEndpoint.post(
    "confirmBankAccount",
    "/parties/:id/bank-accounts/:bankAccountId/confirmation",
    {
      params: { id: Uuid, bankAccountId: Uuid },
      headers: tenantHeaders,
      success: PartyBankAccount,
      error: errors,
    },
  )
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
  HttpApiEndpoint.get("getLegalEntityDay", "/legal-entities/:id/day", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: LegalEntityDay,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("setLegalEntityTimeZone", "/legal-entities/:id/time-zone", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ timeZone: Schema.NullOr(ShortString) }),
    success: LegalEntityDay,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getDocumentColor", "/legal-entities/:id/document-color", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: DocumentColor,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("setDocumentColor", "/legal-entities/:id/document-color", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ color: DocumentColor.fields.color }),
    success: DocumentColor,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listRegisteredPlaces", "/parties/:id/registered-places", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: Schema.Array(RegisteredPlace),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("addRegisteredPlace", "/parties/:id/registered-places", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      scheme: ShortString,
      value: ShortString,
      name: ShortString,
      validFrom: RegisteredPlace.fields.validFrom,
    }),
    success: RegisteredPlace.pipe(HttpApiSchema.status(201)),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("endRegisteredPlace", "/registered-places/:id/end", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ validUntil: RegisteredPlace.fields.validFrom }),
    success: RegisteredPlace,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("setBranchPlace", "/branches/:id/registered-place", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ placeId: Schema.NullOr(Uuid) }),
    success: HttpApiSchema.NoContent,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listOrgUnits", "/org-units", {
    headers: tenantHeaders,
    success: Schema.Array(OrgUnit),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("createOrgUnit", "/org-units", {
    headers: tenantHeaders,
    payload: Schema.Struct({
      kind: OrgUnitKind,
      name: ShortString,
      parentId: Schema.optionalKey(Uuid),
      currency: Schema.optionalKey(Schema.String),
    }),
    success: OrgUnit.pipe(HttpApiSchema.status(201)),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("moveOrgUnit", "/org-units/:id/move", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ parentId: Uuid }),
    success: OrgUnit,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("assignLegalEntityToOrgUnit", "/org-units/:id/legal-entities", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ legalEntityId: Uuid }),
    success: OrgUnit,
    error: errors,
  }).middleware(BearerAuth),
)

const PartyHttpApi = moduleApi(PartyHttpGroup)

export const PartyHttpErrors = apiErrorMapping({
  ...BaseApiErrorPolicy,
  BranchAlreadyExists: "conflict",
  BranchNotFound: "not_found",
  ExternalIdentifierAlreadyAssigned: "conflict",
  ExternalIdentifierInvalid: "conflict",
  LegalEntityAlreadyExists: "conflict",
  DocumentColorTooPale: "conflict",
  LegalEntityNotFound: "not_found",
  OrganizationRequired: "conflict",
  TenantTimeZoneUnknown: "service_unavailable",
  OrgUnitInvalid: "conflict",
  OrgUnitNotFound: "not_found",
  PartyBankAccountAlreadyExists: "conflict",
  PartyBankAccountEnteredBySelf: "forbidden",
  PartyBankAccountNotFound: "not_found",
  PartyPrimaryAddressExists: "conflict",
  PartyNotFound: "not_found",
  PartyRelationshipAlreadyExists: "conflict",
  PartyRelationshipRoleNotAssigned: "conflict",
  PartyRepresentationAlreadyExists: "conflict",
  PartyRepresentationNotFound: "not_found",
  PartyRepresentationUserAccountNotFound: "not_found",
  PartyRoleAlreadyAssigned: "conflict",
  RegisteredPlaceInvalid: "conflict",
  RegisteredPlaceNotFound: "not_found",
  RegisteredPlaceNumberTaken: "conflict",
})

const coreApiEffect = PartyHttpErrors.apiEffect

export const PartyHttpHandlers = HttpApiBuilder.group(PartyHttpApi, "Parties", (handlers) =>
  Effect.gen(function* () {
    const party = yield* PartyService
    const contacts = yield* PartyContactService
    const orgUnits = yield* OrgUnitService
    const legalEntityDays = yield* LegalEntityDayService
    const places = yield* RegisteredPlaceService
    const documentColors = yield* DocumentColorService

    const partyScope = (headers: { "x-tenant-id": string }, params: { id: string }) =>
      Effect.gen(function* () {
        const principal = yield* CurrentPrincipal

        return { principal, tenantId: headers["x-tenant-id"], partyId: params.id }
      })

    const suppliers = documentListOperations(yield* SupplierList)

    return handlers
      .handle("listSuppliers", suppliers.list)
      .handle("describeSupplierFilters", suppliers.describe)
      .handle("countSuppliers", suppliers.count)
      .handle("countSupplierValues", suppliers.countValues)
      .handle(
        "getLegalEntityDay",
        Effect.fn("Http.Parties.getLegalEntityDay")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            legalEntityDays.get({
              principal,
              tenantId: headers["x-tenant-id"],
              legalEntityId: params.id,
            }),
          )
        }),
      )
      .handle(
        "setLegalEntityTimeZone",
        Effect.fn("Http.Parties.setLegalEntityTimeZone")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            legalEntityDays.setTimeZone({
              principal,
              tenantId: headers["x-tenant-id"],
              legalEntityId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "getDocumentColor",
        Effect.fn("Http.Parties.getDocumentColor")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documentColors.get({
              principal,
              tenantId: headers["x-tenant-id"],
              legalEntityId: params.id,
            }),
          )
        }),
      )
      .handle(
        "setDocumentColor",
        Effect.fn("Http.Parties.setDocumentColor")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documentColors.set({
              principal,
              tenantId: headers["x-tenant-id"],
              legalEntityId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "listRegisteredPlaces",
        Effect.fn("Http.Parties.listRegisteredPlaces")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            places.list({ principal, tenantId: headers["x-tenant-id"], partyId: params.id }),
          )
        }),
      )
      .handle(
        "addRegisteredPlace",
        Effect.fn("Http.Parties.addRegisteredPlace")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            places.add({
              principal,
              tenantId: headers["x-tenant-id"],
              partyId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "endRegisteredPlace",
        Effect.fn("Http.Parties.endRegisteredPlace")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            places.end({
              principal,
              tenantId: headers["x-tenant-id"],
              placeId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "setBranchPlace",
        Effect.fn("Http.Parties.setBranchPlace")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          yield* coreApiEffect(
            places.setBranchPlace({
              principal,
              tenantId: headers["x-tenant-id"],
              branchId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "listOrgUnits",
        Effect.fn("Http.Parties.listOrgUnits")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            orgUnits.list({ principal, tenantId: headers["x-tenant-id"] }),
          )
        }),
      )
      .handle(
        "createOrgUnit",
        Effect.fn("Http.Parties.createOrgUnit")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            orgUnits.create({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
      .handle(
        "moveOrgUnit",
        Effect.fn("Http.Parties.moveOrgUnit")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            orgUnits.move({
              principal,
              tenantId: headers["x-tenant-id"],
              unitId: params.id,
              parentId: payload.parentId,
            }),
          )
        }),
      )
      .handle(
        "assignLegalEntityToOrgUnit",
        Effect.fn("Http.Parties.assignLegalEntityToOrgUnit")(function* ({
          headers,
          params,
          payload,
        }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            orgUnits.assignLegalEntity({
              principal,
              tenantId: headers["x-tenant-id"],
              unitId: params.id,
              legalEntityId: payload.legalEntityId,
            }),
          )
        }),
      )
      .handle(
        "getContactBook",
        Effect.fn("Http.Parties.getContactBook")(function* ({ headers, params }) {
          return yield* coreApiEffect(contacts.getContactBook(yield* partyScope(headers, params)))
        }),
      )
      .handle(
        "addAddress",
        Effect.fn("Http.Parties.addAddress")(function* ({ headers, params, payload }) {
          const scope = yield* partyScope(headers, params)

          return yield* coreApiEffect(contacts.addAddress({ ...scope, ...payload }))
        }),
      )
      .handle(
        "setDocumentPreferences",
        Effect.fn("Http.Parties.setDocumentPreferences")(function* ({ headers, params, payload }) {
          const scope = yield* partyScope(headers, params)

          return yield* coreApiEffect(contacts.setDocumentPreferences({ ...scope, ...payload }))
        }),
      )
      .handle(
        "addContact",
        Effect.fn("Http.Parties.addContact")(function* ({ headers, params, payload }) {
          const scope = yield* partyScope(headers, params)

          return yield* coreApiEffect(contacts.addContact({ ...scope, ...payload }))
        }),
      )
      .handle(
        "addBankAccount",
        Effect.fn("Http.Parties.addBankAccount")(function* ({ headers, params, payload }) {
          const scope = yield* partyScope(headers, params)

          return yield* coreApiEffect(contacts.addBankAccount({ ...scope, ...payload }))
        }),
      )
      .handle(
        "confirmBankAccount",
        Effect.fn("Http.Parties.confirmBankAccount")(function* ({ headers, params }) {
          const scope = yield* partyScope(headers, params)

          return yield* coreApiEffect(
            contacts.confirmBankAccount({ ...scope, bankAccountId: params.bankAccountId }),
          )
        }),
      )
      .handle(
        "list",
        Effect.fn("Http.Parties.list")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            party.list({
              principal,
              tenantId: headers["x-tenant-id"],
              ...query,
            }),
          )
        }),
      )
      .handle(
        "get",
        Effect.fn("Http.Parties.get")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            party.getDetail({
              principal,
              tenantId: headers["x-tenant-id"],
              partyId: params.id,
            }),
          )
        }),
      )
      .handle(
        "create",
        Effect.fn("Http.Parties.create")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            party.create({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
      .handle(
        "createLegalEntity",
        Effect.fn("Http.Parties.createLegalEntity")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            party.createLegalEntity({
              principal,
              tenantId: headers["x-tenant-id"],
              organizationId: params.id,
            }),
          )
        }),
      )
      .handle(
        "createBranch",
        Effect.fn("Http.Parties.createBranch")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            party.createBranch({
              principal,
              tenantId: headers["x-tenant-id"],
              legalEntityId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "assignRole",
        Effect.fn("Http.Parties.assignRole")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            party.assignRole({
              principal,
              tenantId: headers["x-tenant-id"],
              partyId: params.id,
              role: payload.role,
            }),
          )
        }),
      )
      .handle(
        "attachIdentifier",
        Effect.fn("Http.Parties.attachIdentifier")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            party.attachIdentifier({
              principal,
              tenantId: headers["x-tenant-id"],
              partyId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "createRelationship",
        Effect.fn("Http.Parties.createRelationship")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            party.createRelationship({
              principal,
              tenantId: headers["x-tenant-id"],
              partyId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "createRepresentation",
        Effect.fn("Http.Parties.createRepresentation")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            party.createPartyRepresentation({
              principal,
              tenantId: headers["x-tenant-id"],
              partyId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "setRepresentationActive",
        Effect.fn("Http.Parties.setRepresentationActive")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            party.setPartyRepresentationActive({
              principal,
              tenantId: headers["x-tenant-id"],
              representationId: params.id,
              active: payload.active,
            }),
          )
        }),
      )
      .handle(
        "findRelatedPartyPaths",
        Effect.fn("Http.Parties.findRelatedPartyPaths")(function* ({ headers, params, query }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            party.findRelatedPartyPaths({
              principal,
              tenantId: headers["x-tenant-id"],
              sourcePartyId: params.id,
              ...query,
            }),
          )
        }),
      )
  }),
)
