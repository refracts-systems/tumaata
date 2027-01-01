import * as Effect from "effect/Effect"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiGroup from "effect/http-api/HttpApiGroup"
import * as HttpApiSchema from "effect/http-api/HttpApiSchema"

import {
  ApiErrors,
  apiErrorMapping,
  BaseApiErrorPolicy,
  BearerAuth,
  CurrentPrincipal,
  moduleApi,
  TenantHeaders,
  Uuid,
} from "../../http/mod.ts"
import { ListConditionRefused, refusedCondition } from "../../list-filters/mod.ts"
import {
  ChooseColumnsPayload,
  ListName,
  ListView,
  ListViews,
  PinListViewsPayload,
  SaveListViewPayload,
} from "./contract.ts"
import type { OwnerListViews } from "./owner.ts"
import { ListViewService } from "./service.ts"

const ofList = { list: ListName }
const ofView = { list: ListName, id: Uuid }

/** The views of every list; `list` is the document type that it shows (ADR-0299). */
export const ListViewsHttpGroup = HttpApiGroup.make("ListViews").add(
  HttpApiEndpoint.get("listViews", "/list-views/:list", {
    params: ofList,
    headers: TenantHeaders,
    query: { legalEntityId: Uuid },
    success: ListViews,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("saveListView", "/list-views/:list/views/:id", {
    params: ofView,
    headers: TenantHeaders,
    payload: SaveListViewPayload,
    success: ListView,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.delete("removeListView", "/list-views/:list/views/:id", {
    params: ofView,
    headers: TenantHeaders,
    success: HttpApiSchema.NoContent,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("pinListViews", "/list-views/:list/pinned", {
    params: ofList,
    headers: TenantHeaders,
    payload: PinListViewsPayload,
    success: HttpApiSchema.NoContent,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("chooseListColumns", "/list-views/:list/columns", {
    params: ofList,
    headers: TenantHeaders,
    payload: ChooseColumnsPayload,
    success: HttpApiSchema.NoContent,
    error: ApiErrors,
  }).middleware(BearerAuth),
)

const { toApiError } = apiErrorMapping({
  ...BaseApiErrorPolicy,
  ListNotFound: "not_found",
  ListViewNameTaken: "conflict",
  ListViewNotFound: "not_found",
  RoleNotFound: "not_found",
  TooManyListViews: "conflict",
})

type Request<Params> = {
  readonly headers: { readonly "x-tenant-id": string }
  readonly params: { readonly list: string } & Params
}

/** What each route does, with every failure in its transport form. */
const listViewOperations = Effect.map(ListViewService, (service) => {
  const answer = <A, E extends ListConditionRefused | Parameters<typeof toApiError>[0]>(
    { headers, params }: Request<unknown>,
    ask: (
      views: OwnerListViews,
      caller: {
        readonly principal: typeof CurrentPrincipal.Service
        readonly tenantId: string
      },
    ) => Effect.Effect<A, E>,
  ) =>
    Effect.gen(function* () {
      const principal = yield* CurrentPrincipal
      const views = yield* service.of(params.list)

      return yield* ask(views, { principal, tenantId: headers["x-tenant-id"] })
    }).pipe(
      Effect.mapError((error) =>
        error instanceof ListConditionRefused ? refusedCondition(error) : toApiError(error),
      ),
    )

  return {
    listViews: (
      request: Request<unknown> & { readonly query: { readonly legalEntityId: string } },
    ) => answer(request, (views, caller) => views.list({ ...caller, ...request.query })),
    saveListView: (
      request: Request<{ readonly id: string }> & {
        readonly payload: typeof SaveListViewPayload.Type
      },
    ) =>
      answer(request, (views, caller) =>
        views.save({
          ...caller,
          legalEntityId: request.payload.legalEntityId,
          viewId: request.params.id,
          view: request.payload,
        }),
      ),
    removeListView: (request: Request<{ readonly id: string }>) =>
      answer(request, (views, caller) => views.remove({ ...caller, viewId: request.params.id })),
    pinListViews: (
      request: Request<unknown> & { readonly payload: typeof PinListViewsPayload.Type },
    ) => answer(request, (views, caller) => views.pin({ ...caller, ...request.payload })),
    chooseListColumns: (
      request: Request<unknown> & { readonly payload: typeof ChooseColumnsPayload.Type },
    ) => answer(request, (views, caller) => views.chooseColumns({ ...caller, ...request.payload })),
  }
})

export const ListViewsHttpHandlers = HttpApiBuilder.group(
  moduleApi(ListViewsHttpGroup),
  "ListViews",
  (handlers) => Effect.map(listViewOperations, (operations) => handlers.handleAll(operations)),
)
