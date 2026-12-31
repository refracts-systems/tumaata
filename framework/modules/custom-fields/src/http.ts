import * as Effect from "effect/Effect"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiSchema from "effect/http-api/HttpApiSchema"
import * as Schema from "effect/Schema"

import { ApiErrors, BearerAuth, CurrentPrincipal, TenantHeaders, Uuid } from "../../http/mod.ts"
import {
  ChangeOptionsPayload,
  CustomFieldDefinition,
  CustomFieldKey,
  CustomFieldUsage,
  CustomFieldValues,
  DefineFieldPayload,
  ReferencedDocument,
  ReferenceLabels,
} from "./contract.ts"
import { CustomFieldsJsonSchema } from "./json-schema.ts"
import type { OwnerCustomFields } from "./owner.ts"

/** The routes of one released document type's custom fields; the owner adds them to its own group. */

const ValuesPayload = Schema.Struct({ values: CustomFieldValues })
const CandidatesQuery = { search: Schema.String.check(Schema.isMaxLength(200)) }

/** `document` names the operations, such as `Bill` in `getBillCustomFields`; `path` lists the documents. */
export const customFieldEndpoints = <
  const Document extends string,
  const Path extends `/${string}`,
>(
  document: Document,
  path: Path,
) =>
  [
    HttpApiEndpoint.get(`list${document}CustomFields`, `${path}/custom-fields`, {
      headers: TenantHeaders,
      success: Schema.Array(CustomFieldDefinition),
      error: ApiErrors,
    }).middleware(BearerAuth),
    HttpApiEndpoint.get(`describe${document}CustomFields`, `${path}/custom-fields/schema`, {
      headers: TenantHeaders,
      success: CustomFieldsJsonSchema,
      error: ApiErrors,
    }).middleware(BearerAuth),
    HttpApiEndpoint.get(`count${document}CustomFieldUsage`, `${path}/custom-fields/usage`, {
      headers: TenantHeaders,
      success: Schema.Array(CustomFieldUsage),
      error: ApiErrors,
    }).middleware(BearerAuth),
    HttpApiEndpoint.post(`define${document}CustomField`, `${path}/custom-fields`, {
      headers: TenantHeaders,
      payload: DefineFieldPayload,
      success: CustomFieldDefinition.pipe(HttpApiSchema.status(201)),
      error: ApiErrors,
    }).middleware(BearerAuth),
    HttpApiEndpoint.put(
      `change${document}CustomFieldOptions`,
      `${path}/custom-fields/:key/options`,
      {
        params: { key: CustomFieldKey },
        headers: TenantHeaders,
        payload: ChangeOptionsPayload,
        success: CustomFieldDefinition,
        error: ApiErrors,
      },
    ).middleware(BearerAuth),
    HttpApiEndpoint.get(
      `get${document}CustomFieldReferences`,
      `${path}/:id/custom-fields/references`,
      {
        params: { id: Uuid },
        headers: TenantHeaders,
        success: ReferenceLabels,
        error: ApiErrors,
      },
    ).middleware(BearerAuth),
    HttpApiEndpoint.get(
      `search${document}CustomFieldCandidates`,
      `${path}/:id/custom-fields/:key/candidates`,
      {
        params: { id: Uuid, key: CustomFieldKey },
        headers: TenantHeaders,
        query: CandidatesQuery,
        success: Schema.Array(ReferencedDocument),
        error: ApiErrors,
      },
    ).middleware(BearerAuth),
    HttpApiEndpoint.get(`get${document}CustomFields`, `${path}/:id/custom-fields`, {
      params: { id: Uuid },
      headers: TenantHeaders,
      success: CustomFieldValues,
      error: ApiErrors,
    }).middleware(BearerAuth),
    HttpApiEndpoint.post(`set${document}CustomFields`, `${path}/:id/custom-fields`, {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: ValuesPayload,
      success: CustomFieldValues,
      error: ApiErrors,
    }).middleware(BearerAuth),
  ] as const

type Request = { readonly headers: { readonly "x-tenant-id": string } }

type OnDocument = Request & { readonly params: { readonly id: string } }

type OnField = Request & { readonly params: { readonly key: string } }

/** What each route does, with failures left to the owner's own transport mapping. */
export const customFieldOperations = <E>(fields: OwnerCustomFields<E>) => {
  const caller = ({ headers }: Request) =>
    Effect.map(CurrentPrincipal, (principal) => ({ principal, tenantId: headers["x-tenant-id"] }))

  const onDocument = (request: OnDocument) =>
    Effect.map(caller(request), (scope) => ({ ...scope, documentId: request.params.id }))

  return {
    list: (request: Request) => Effect.flatMap(caller(request), fields.listFields),
    describe: (request: Request) => Effect.flatMap(caller(request), fields.describeFields),
    countUsage: (request: Request) => Effect.flatMap(caller(request), fields.countUsage),
    define: (request: Request & { readonly payload: typeof DefineFieldPayload.Type }) =>
      Effect.flatMap(caller(request), (scope) =>
        fields.defineField({ ...scope, ...request.payload }),
      ),
    changeOptions: (request: OnField & { readonly payload: typeof ChangeOptionsPayload.Type }) =>
      Effect.flatMap(caller(request), (scope) =>
        fields.changeOptions({ ...scope, key: request.params.key, ...request.payload }),
      ),
    references: (request: OnDocument) => Effect.flatMap(onDocument(request), fields.getReferences),
    candidates: (request: OnDocument & OnField & { readonly query: { readonly search: string } }) =>
      Effect.flatMap(onDocument(request), (scope) =>
        fields.searchCandidates({ ...scope, key: request.params.key, ...request.query }),
      ),
    values: (request: OnDocument) => Effect.flatMap(onDocument(request), fields.getValues),
    setValues: (request: OnDocument & { readonly payload: typeof ValuesPayload.Type }) =>
      Effect.flatMap(onDocument(request), (scope) =>
        fields.setValues({ ...scope, ...request.payload }),
      ),
  }
}

/** How the failures of these routes reach a client; the owner adds it to its own policy. */
export const CustomFieldErrorPolicy = {
  CustomFieldAlreadyDefined: "conflict",
  CustomFieldDocumentTypeNotReleased: "conflict",
  CustomFieldFilterTooBroad: "conflict",
  CustomFieldNotDefined: "conflict",
  CustomFieldReferenceNotReleased: "conflict",
  CustomFieldRequired: "conflict",
  CustomFieldValueInvalid: "conflict",
} as const
