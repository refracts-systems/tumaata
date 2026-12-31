import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"

import {
  ApiConflict,
  ApiErrors,
  apiErrorMapping,
  BaseApiErrorPolicy,
  BearerAuth,
  CurrentPrincipal,
  ReadLimit,
  TenantHeaders,
  Uuid,
} from "../../http/mod.ts"
import { type ListCondition, ListConditionsParameter, ListFieldDescription } from "./contract.ts"
import {
  CountDocumentsInput,
  CountDocumentValuesInput,
  CountedValues,
  type DocumentList,
  ListCount,
  ListCursor,
  type ListFailure,
  ListValueCount,
} from "./documents-contract.ts"
import { ListConditionRefused } from "./errors.ts"

const ListQuestion = {
  legalEntityId: Uuid,
  /** The conditions as a JSON list, so the address of a page holds them (ADR-0288). */
  filter: Schema.optionalKey(ListConditionsParameter),
  search: CountDocumentsInput.fields.search,
}

/** The routes of one list; the names say what they list, in the singular and the plural. */
export const documentListEndpoints = <
  const One extends string,
  const Many extends string,
  const Path extends `/${string}`,
  Page extends Schema.Top,
>(
  { one, many, page }: { readonly one: One; readonly many: Many; readonly page: Page },
  path: Path,
) =>
  [
    HttpApiEndpoint.get(`list${many}`, path, {
      headers: TenantHeaders,
      query: { ...ListQuestion, after: Schema.optionalKey(ListCursor), limit: ReadLimit },
      success: page,
      error: ApiErrors,
    }).middleware(BearerAuth),
    HttpApiEndpoint.get(`describe${one}Filters`, `${path}/filters`, {
      headers: TenantHeaders,
      query: { legalEntityId: Uuid },
      success: Schema.Array(ListFieldDescription),
      error: ApiErrors,
    }).middleware(BearerAuth),
    HttpApiEndpoint.get(`count${many}`, `${path}/count`, {
      headers: TenantHeaders,
      query: {
        ...ListQuestion,
        /** The whole number, instead of one that stops at 1,000. */
        exact: Schema.optionalKey(Schema.Literal("true")),
      },
      success: ListCount,
      error: ApiErrors,
    }).middleware(BearerAuth),
    HttpApiEndpoint.get(`count${one}Values`, `${path}/values`, {
      headers: TenantHeaders,
      query: {
        ...ListQuestion,
        field: CountDocumentValuesInput.fields.field,
        /** A JSON list of the values to count. */
        values: Schema.optionalKey(Schema.fromJsonString(CountedValues)),
      },
      success: Schema.Array(ListValueCount),
      error: ApiErrors,
    }).middleware(BearerAuth),
  ] as const

const { toApiError } = apiErrorMapping({
  ...BaseApiErrorPolicy,
  CustomFieldFilterTooBroad: "conflict",
})

type TooBroad = { readonly _tag: "CustomFieldFilterTooBroad" }

/** A refused condition says what the list takes instead. */
export const refusedCondition = ({ _tag, field, wrong, allowed }: ListConditionRefused) =>
  new ApiConflict({
    code: _tag,
    problems: allowed.map((detail) => ({ kind: wrong, node: field, detail })),
  })

const answer = <A, E extends ListConditionRefused | ListFailure | TooBroad, R>(
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.mapError(effect, (error: ListConditionRefused | ListFailure | TooBroad) =>
    error instanceof ListConditionRefused ? refusedCondition(error) : toApiError(error),
  )

interface Request<Query> {
  readonly headers: { readonly "x-tenant-id": string }
  readonly query: Query
}

type Filter = { readonly filter?: ReadonlyArray<ListCondition> | undefined }

/** A question about a list, with the caller who asks it. */
const asked = <const Query extends Filter>({
  headers,
  query: { filter, ...query },
}: Request<Query>) =>
  Effect.map(CurrentPrincipal, (principal) => ({
    principal,
    tenantId: headers["x-tenant-id"],
    ...query,
    conditions: filter ?? [],
  }))

type Question = Filter & { readonly legalEntityId: string; readonly search?: string }

/** What each route does, with every failure in its transport form. */
export const documentListOperations = <Row, E extends TooBroad = never>(
  list: DocumentList<Row, E>,
) => ({
  list: (request: Request<Question & { readonly after?: string; readonly limit?: number }>) =>
    answer(Effect.flatMap(asked(request), list.list)),
  describe: ({ headers, query }: Request<{ readonly legalEntityId: string }>) =>
    answer(
      Effect.flatMap(CurrentPrincipal, (principal) =>
        list.fields({ principal, tenantId: headers["x-tenant-id"], ...query }),
      ),
    ),
  count: ({ headers, query: { exact, ...query } }: Request<Question & { exact?: "true" }>) =>
    answer(
      Effect.flatMap(asked({ headers, query }), (question) =>
        list.count({ ...question, exact: exact !== undefined }),
      ),
    ),
  countValues: (
    request: Request<
      Question & { readonly field: string; readonly values?: ReadonlyArray<string> }
    >,
  ) => answer(Effect.flatMap(asked(request), list.countValues)),
})
