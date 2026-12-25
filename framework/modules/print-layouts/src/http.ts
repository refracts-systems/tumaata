import * as Effect from "effect/Effect"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiSchema from "effect/http-api/HttpApiSchema"
import * as Schema from "effect/Schema"

import { ApiErrors, BearerAuth, CurrentPrincipal, TenantHeaders, Uuid } from "../../http/mod.ts"
import {
  PrintLayout,
  PrintLayoutName,
  PrintLayoutRule,
  PrintLayoutSettings,
  PrintLayoutVersion,
  ReleasedPrintOptions,
} from "./contract.ts"
import type { OwnerPrintLayout } from "./owner.ts"

/** The routes of one released document type's layouts; the owner adds them to its own group. */

const LegalEntityQuery = { legalEntityId: Uuid }

const CreatePayload = Schema.Struct({
  ...LegalEntityQuery,
  name: PrintLayoutName,
  rule: PrintLayoutRule,
  settings: PrintLayoutSettings,
})

const UpdatePayload = Schema.Struct({
  ...LegalEntityQuery,
  name: PrintLayoutName,
  rule: Schema.optionalKey(PrintLayoutRule),
})

const SavePayload = Schema.Struct({
  ...LegalEntityQuery,
  /** Without it the default layout is saved. */
  layoutId: Schema.optionalKey(Uuid),
  expectedVersion: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  settings: PrintLayoutSettings,
})

/** `document` names the operations, such as `Invoice` in `getInvoicePrintLayout`. */
export const printLayoutEndpoints = <
  const Document extends string,
  const Path extends `/${string}`,
>(
  document: Document,
  path: Path,
) =>
  [
    HttpApiEndpoint.get(`get${document}PrintLayout`, path, {
      headers: TenantHeaders,
      query: LegalEntityQuery,
      success: Schema.Struct({
        released: ReleasedPrintOptions,
        active: Schema.NullOr(PrintLayoutVersion),
        layouts: Schema.Array(PrintLayout),
      }),
      error: ApiErrors,
    }).middleware(BearerAuth),
    HttpApiEndpoint.post(`create${document}PrintLayout`, `${path}/named`, {
      headers: TenantHeaders,
      payload: CreatePayload,
      success: PrintLayout.pipe(HttpApiSchema.status(201)),
      error: ApiErrors,
    }).middleware(BearerAuth),
    HttpApiEndpoint.put(`update${document}PrintLayout`, `${path}/named/:id`, {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: UpdatePayload,
      success: PrintLayout,
      error: ApiErrors,
    }).middleware(BearerAuth),
    HttpApiEndpoint.delete(`remove${document}PrintLayout`, `${path}/named/:id`, {
      params: { id: Uuid },
      headers: TenantHeaders,
      query: LegalEntityQuery,
      error: ApiErrors,
    }).middleware(BearerAuth),
    HttpApiEndpoint.post(`save${document}PrintLayout`, path, {
      headers: TenantHeaders,
      payload: SavePayload,
      success: PrintLayoutVersion.pipe(HttpApiSchema.status(201)),
      error: ApiErrors,
    }).middleware(BearerAuth),
  ] as const

type Request = { readonly headers: { readonly "x-tenant-id": string } }

/** What each route does, with failures left to the owner's own transport mapping. */
export const printLayoutOperations = <E>(layouts: OwnerPrintLayout<E>) => {
  const caller = ({ headers }: Request) =>
    Effect.map(CurrentPrincipal, (principal) => ({ principal, tenantId: headers["x-tenant-id"] }))

  return {
    get: Effect.fnUntraced(function* (
      request: Request & { readonly query: { readonly legalEntityId: string } },
    ) {
      return yield* layouts.getLayout({ ...(yield* caller(request)), ...request.query })
    }),
    create: Effect.fnUntraced(function* (
      request: Request & { readonly payload: typeof CreatePayload.Type },
    ) {
      return yield* layouts.createLayout({ ...(yield* caller(request)), ...request.payload })
    }),
    update: Effect.fnUntraced(function* (
      request: Request & {
        readonly params: { readonly id: string }
        readonly payload: typeof UpdatePayload.Type
      },
    ) {
      return yield* layouts.updateLayout({
        ...(yield* caller(request)),
        layoutId: request.params.id,
        ...request.payload,
      })
    }),
    remove: Effect.fnUntraced(function* (
      request: Request & {
        readonly params: { readonly id: string }
        readonly query: { readonly legalEntityId: string }
      },
    ) {
      return yield* layouts.removeLayout({
        ...(yield* caller(request)),
        layoutId: request.params.id,
        ...request.query,
      })
    }),
    save: Effect.fnUntraced(function* (
      request: Request & { readonly payload: typeof SavePayload.Type },
    ) {
      return yield* layouts.saveLayout({ ...(yield* caller(request)), ...request.payload })
    }),
  }
}

/** How the failures of these routes reach a client; the owner adds it to its own policy. */
export const PrintLayoutErrorPolicy = {
  PrintLayoutDocumentTypeNotReleased: "conflict",
  PrintLayoutNotFound: "not_found",
  PrintLayoutOptionNotReleased: "conflict",
  PrintLayoutRefused: "conflict",
  PrintLayoutVersionConflict: "conflict",
} as const
