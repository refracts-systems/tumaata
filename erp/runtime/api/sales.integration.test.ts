import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import { Etag, HttpPlatform } from "effect/http"
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware"
import * as HttpApiTest from "effect/http-api/HttpApiTest"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"

import { noDocumentLists } from "../../../tests/support/no-document-lists.ts"
import { partial } from "../../../tests/support/partial.ts"
import { AuthService, type AuthServiceContract } from "../../../framework/modules/auth/mod.ts"
import {
  SalesCustomerFields,
  CustomerGroupService,
  SalesDocumentService,
  type SalesDocumentServiceContract,
  SalesService,
  type SalesQuotationType,
  type SalesService as SalesServiceContract,
} from "../../modules/sales/mod.ts"
import { BearerAuth, CurrentPrincipal, TumaataApi } from "./api.ts"
import { SalesHttpHandlers as SalesHandlers } from "../../modules/sales/http.ts"

const tenantId = "018f2000-0000-7000-8000-000000000001"
const customerId = "018f2000-0000-7000-8000-000000000002"
const quotationId = "018f2000-0000-7000-8000-000000000003"
const orderId = "018f2000-0000-7000-8000-000000000004"
const itemId = "018f2000-0000-7000-8000-000000000005"
const principal = { userAccountId: "sales-api-user", sessionId: "sales-api-session" }

const customer = {
  id: customerId,
  tenantId,
  name: "Sales Customer",
  email: "sales@example.test",
}

const quotation = {
  id: quotationId,
  tenantId,
  customerId,
  status: "draft" as const,
  number: null,
  total: "10.00",
}

const draftOrder = {
  id: orderId,
  tenantId,
  customerId,
  quotationId,
  status: "draft" as const,
  number: null,
  confirmedAt: null,
  total: "10.00",
  lines: [{ itemId, quantity: "1", unitPrice: "10.00" }],
}

const confirmedOrder = {
  ...draftOrder,
  status: "confirmed" as const,
  number: "SO/2026/00001",
  confirmedAt: "2026-09-13T00:00:00.000Z",
}

const cancelledOrder = { ...confirmedOrder, status: "cancelled" as const }

const documentQuotation: SalesQuotationType = {
  id: quotationId,
  tenantId,
  customerId,
  legalEntityId: "018f2000-0000-7000-8000-000000000006",
  status: "draft",
  number: null,
  validUntil: "2026-12-31",
  total: "10.00",
  lines: [],
}

type SalesCustomerFieldsContract = typeof SalesCustomerFields.Service

const expiredAsOf: string[] = []

const salesDocuments = partial<SalesDocumentServiceContract>()({
  expireQuotations: ({ asOf }: Parameters<SalesDocumentServiceContract["expireQuotations"]>[0]) =>
    Effect.sync(() => {
      expiredAsOf.push(asOf)

      return [quotationId]
    }),
  draftQuotation: () => Effect.succeed(documentQuotation),
  getQuotation: () => Effect.succeed(documentQuotation),
  sendQuotation: () => Effect.succeed({ ...documentQuotation, status: "sent" as const }),
  convertQuotation: () => Effect.succeed({ orderId }),
})

const salesService = (observedInputs: unknown[]): SalesServiceContract => ({
  listCustomers: (input) =>
    Effect.sync(() => {
      observedInputs.push(input)

      return [customer]
    }),
  getCustomer: () => Effect.succeed(customer),
  createCustomer: () => Effect.succeed(customer),
  listQuotations: () => Effect.succeed([quotation]),
  getQuotation: () => Effect.succeed(quotation),
  createQuotation: () => Effect.succeed(quotation),
  listOrders: () => Effect.succeed([draftOrder]),
  getOrder: () => Effect.succeed(draftOrder),
  createOrder: () => Effect.succeed(draftOrder),
  confirmOrder: () => Effect.succeed(confirmedOrder),
  cancelConfirmedOrder: () => Effect.succeed(cancelledOrder),
  getConfirmedOrderTotal: () => Effect.succeed("10.00"),
})

const TestHttpServices = Layer.mergeAll(Path.layer, Etag.layerWeak, HttpPlatform.layer).pipe(
  Layer.provideMerge(FileSystem.layerNoop({})),
)

it.layer(TestHttpServices)("sales API contracts", (it) => {
  it.effect("forwards tenant and bearer context across Sales reads and commands", () =>
    Effect.gen(function* () {
      const observedInputs: unknown[] = []

      const bearer = Layer.succeed(BearerAuth, {
        bearer: (effect) => Effect.provideService(effect, CurrentPrincipal, principal),
      })

      const bearerClient = HttpApiMiddleware.layerClient(BearerAuth, ({ request, next }) =>
        next(HttpClientRequest.bearerToken(request, "sales-token")),
      )

      const handlers = SalesHandlers.pipe(
        Layer.provide(bearer),
        Layer.provide(noDocumentLists),
        Layer.provide(
          Layer.succeed(
            AuthService,
            partial<AuthServiceContract>()({
              currentTenantDate: () => Effect.succeed("2027-01-11"),
            }),
          ),
        ),
        Layer.provide(Layer.succeed(SalesService, salesService(observedInputs))),
        Layer.provide(Layer.succeed(SalesDocumentService, salesDocuments)),
        Layer.provide(
          Layer.succeed(CustomerGroupService, partial<typeof CustomerGroupService.Service>()({})),
        ),
        Layer.provide(
          Layer.succeed(SalesCustomerFields, partial<SalesCustomerFieldsContract>()({})),
        ),
      )

      const client = yield* HttpApiTest.groups(TumaataApi, ["Sales"]).pipe(
        Effect.provide(Layer.mergeAll(handlers, bearerClient, bearer)),
      )

      const headers = { "x-tenant-id": tenantId }

      assert.deepStrictEqual(
        yield* client.Sales.listCustomers({ headers, query: { search: "sales", limit: 10 } }),
        [customer],
      )
      // SAFETY: the test calls this double only with inputs of the shape it reads.
      const captured = observedInputs.at(-1) as { tenantId: string; principal: typeof principal }
      assert.strictEqual(captured.tenantId, tenantId)
      assert.deepStrictEqual(captured.principal, principal)
      assert.deepStrictEqual(
        yield* client.Sales.getCustomer({ params: { id: customerId }, headers }),
        customer,
      )
      assert.deepStrictEqual(
        yield* client.Sales.listQuotations({
          headers,
          query: { customerId, status: "draft", limit: 10 },
        }),
        [quotation],
      )
      assert.deepStrictEqual(
        yield* client.Sales.getQuotation({ params: { id: quotationId }, headers }),
        quotation,
      )
      assert.deepStrictEqual(
        yield* client.Sales.listOrders({
          headers,
          query: { customerId, status: "draft", limit: 10 },
        }),
        [draftOrder],
      )
      assert.deepStrictEqual(
        yield* client.Sales.getOrder({ params: { id: orderId }, headers }),
        draftOrder,
      )
      assert.deepStrictEqual(
        yield* client.Sales.createCustomer({
          headers,
          payload: { name: customer.name, email: customer.email },
        }),
        customer,
      )
      assert.deepStrictEqual(
        yield* client.Sales.createOrder({
          headers,
          payload: { customerId, quotationId, lines: draftOrder.lines },
        }),
        draftOrder,
      )
      assert.deepStrictEqual(
        yield* client.Sales.confirmOrder({
          params: { id: orderId },
          headers,
          payload: {
            commandId: "sales-command",
            correlationId: "sales-correlation",
            causationId: null,
            idempotencyKey: "sales-confirmation",
          },
        }),
        confirmedOrder,
      )
      assert.deepStrictEqual(
        yield* client.Sales.cancelOrder({ params: { id: orderId }, headers }),
        cancelledOrder,
      )
      assert.deepStrictEqual(
        yield* client.Sales.draftQuotation({
          headers,
          payload: {
            customerId,
            validUntil: "2026-12-31",
            lines: [{ productId: itemId, quantity: "1" }],
          },
        }),
        documentQuotation,
      )
      assert.strictEqual(
        (yield* client.Sales.sendQuotation({ params: { id: quotationId }, headers })).status,
        "sent",
      )
      assert.deepStrictEqual(
        yield* client.Sales.convertQuotation({ params: { id: quotationId }, headers }),
        { orderId },
      )
      assert.deepStrictEqual(yield* client.Sales.expireQuotations({ headers }), {
        quotationIds: [quotationId],
      })
      assert.deepStrictEqual(expiredAsOf, ["2027-01-11"])
    }),
  )
})
