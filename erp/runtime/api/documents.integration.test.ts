import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import { Etag, HttpPlatform } from "effect/http"
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware"
import * as HttpApiTest from "effect/http-api/HttpApiTest"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"

import { partial } from "../../../tests/support/partial.ts"
import {
  DocumentNotFound,
  DocumentSearch,
  DocumentsService,
  ObjectTypes,
  type DocumentChainType,
  type DocumentsServiceContract,
} from "../../modules/documents/mod.ts"
import { DocumentsHttpHandlers } from "../../modules/documents/http.ts"
import { objectTypes } from "../objects.ts"
import { ApiNotFound, BearerAuth, CurrentPrincipal, TumaataApi } from "./api.ts"

const tenantId = "018f5000-0000-7000-8000-000000000001"
const orderId = "018f5000-0000-7000-8000-000000000003"
const missingId = "018f5000-0000-7000-8000-000000000004"
const principal = { userAccountId: "reader-user", sessionId: "reader-session" }

const chain: DocumentChainType = {
  legalEntityId: null,
  nodes: [
    {
      type: "sales.order",
      id: orderId,
      number: null,
      state: "confirmed",
      amount: "140.00",
      date: "2026-10-20",
      current: true,
    },
  ],
  related: [],
  moreRelated: false,
}

const TestHttpServices = Layer.mergeAll(Path.layer, Etag.layerWeak, HttpPlatform.layer).pipe(
  Layer.provideMerge(FileSystem.layerNoop({})),
)

it.layer(TestHttpServices)("document chain API contract", (it) => {
  it.effect("reads a chain for the caller's tenant and maps a missing document", () =>
    Effect.gen(function* () {
      const observed: unknown[] = []

      const bearer = Layer.succeed(BearerAuth, {
        bearer: (effect) => Effect.provideService(effect, CurrentPrincipal, principal),
      })

      const bearerClient = HttpApiMiddleware.layerClient(
        BearerAuth,
        ({ request: outgoing, next }) =>
          next(HttpClientRequest.bearerToken(outgoing, "documents-token")),
      )

      const documents = partial<DocumentsServiceContract>()({
        references: (input: Parameters<DocumentsServiceContract["references"]>[0]) =>
          Effect.succeed(
            input.references.map((reference) => ({
              ...reference,
              access: "denied" as const,
              document: null,
            })),
          ),
        chain: (input: Parameters<DocumentsServiceContract["chain"]>[0]) =>
          input.documentId === missingId
            ? Effect.fail(
                new DocumentNotFound({
                  tenantId,
                  documentType: input.documentType,
                  documentId: input.documentId,
                }),
              )
            : Effect.sync(() => {
                observed.push(input)

                return chain
              }),
      })

      const handlers = DocumentsHttpHandlers.pipe(
        Layer.provide(bearer),
        Layer.provide(Layer.succeed(DocumentsService, documents)),
        Layer.provide(Layer.succeed(DocumentSearch, partial<DocumentSearch>()({}))),
        Layer.provide(Layer.succeed(ObjectTypes, objectTypes)),
      )

      const client = yield* HttpApiTest.groups(TumaataApi, ["Documents"]).pipe(
        Effect.provide(Layer.mergeAll(handlers, bearerClient, bearer)),
      )

      const headers = { "x-tenant-id": tenantId }

      assert.deepStrictEqual(
        yield* client.Documents.documentChain({
          headers,
          query: { documentType: "sales.order", documentId: orderId },
        }),
        chain,
      )
      assert.deepStrictEqual(observed, [
        { principal, tenantId, documentType: "sales.order", documentId: orderId },
      ])

      const references = [{ type: "sales.order", id: orderId }]

      assert.deepStrictEqual(
        yield* client.Documents.documentReferences({ headers, payload: { references } }),
        [{ type: "sales.order", id: orderId, access: "denied", document: null }],
      )

      const kinds = yield* client.Documents.objectTypes({})

      assert.deepStrictEqual(
        kinds.find(({ type }) => type === "sales.order"),
        {
          type: "sales.order",
          words: { id: "Pesanan penjualan", en: "Sales order" },
          read: "sales.order.read",
        },
      )

      const absent = yield* Effect.flip(
        client.Documents.documentChain({
          headers,
          query: { documentType: "sales.order", documentId: missingId },
        }),
      )

      assert.instanceOf(absent, ApiNotFound)
    }),
  )
})
