import * as Effect from "effect/Effect"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiSchema from "effect/http-api/HttpApiSchema"

import { ApiErrors, BearerAuth, CurrentPrincipal, TenantHeaders, Uuid } from "../../http/mod.ts"
import { ListView, ListViews, PinListViewsPayload, SaveListViewPayload } from "./contract.ts"
import type { OwnerListViews } from "./owner.ts"

/** The routes of one list's views; `document` names the operations, and `path` is the list itself. */
export const listViewEndpoints = <const Document extends string, const Path extends `/${string}`>(
  document: Document,
  path: Path,
) =>
  [
    HttpApiEndpoint.get(`list${document}Views`, `${path}/views`, {
      headers: TenantHeaders,
      query: { legalEntityId: Uuid },
      success: ListViews,
      error: ApiErrors,
    }).middleware(BearerAuth),
    HttpApiEndpoint.put(`save${document}View`, `${path}/views/:id`, {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: SaveListViewPayload,
      success: ListView,
      error: ApiErrors,
    }).middleware(BearerAuth),
    HttpApiEndpoint.delete(`remove${document}View`, `${path}/views/:id`, {
      params: { id: Uuid },
      headers: TenantHeaders,
      success: HttpApiSchema.NoContent,
      error: ApiErrors,
    }).middleware(BearerAuth),
    HttpApiEndpoint.put(`pin${document}Views`, `${path}/pinned-views`, {
      headers: TenantHeaders,
      payload: PinListViewsPayload,
      success: HttpApiSchema.NoContent,
      error: ApiErrors,
    }).middleware(BearerAuth),
  ] as const

type Request = { readonly headers: { readonly "x-tenant-id": string } }

type OnView = Request & { readonly params: { readonly id: string } }

/** What each route does, with failures left to the owner's own transport mapping. */
export const listViewOperations = <E>(views: OwnerListViews<E>) => {
  const caller = ({ headers }: Request) =>
    Effect.map(CurrentPrincipal, (principal) => ({ principal, tenantId: headers["x-tenant-id"] }))

  return {
    list: (request: Request & { readonly query: { readonly legalEntityId: string } }) =>
      Effect.flatMap(caller(request), (scope) => views.list({ ...scope, ...request.query })),
    save: (request: OnView & { readonly payload: typeof SaveListViewPayload.Type }) =>
      Effect.flatMap(caller(request), (scope) =>
        views.save({
          ...scope,
          legalEntityId: request.payload.legalEntityId,
          viewId: request.params.id,
          view: request.payload,
        }),
      ),
    remove: (request: OnView) =>
      Effect.flatMap(caller(request), (scope) =>
        views.remove({ ...scope, viewId: request.params.id }),
      ),
    pin: (request: Request & { readonly payload: typeof PinListViewsPayload.Type }) =>
      Effect.flatMap(caller(request), (scope) => views.pin({ ...scope, ...request.payload })),
  }
}

/** How the failures of these routes reach a client; the owner adds it to its own policy. */
export const ListViewErrorPolicy = {
  ListViewNameTaken: "conflict",
  ListViewNotFound: "not_found",
  RoleNotFound: "not_found",
  TooManyListViews: "conflict",
} as const
