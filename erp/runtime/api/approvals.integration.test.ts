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
  ApprovalService,
  ApprovalWithdrawalForbidden,
  SelfApprovalForbidden,
  type ApprovalRequestType,
  type ApprovalServiceContract,
} from "../../../framework/modules/approvals/mod.ts"
import {
  AuthorizationDenied,
  AuthorizationService,
  type AuthorizationServiceContract,
} from "../../../framework/modules/authorization/mod.ts"
import {
  UserAccountService,
  type UserAccountServiceContract,
} from "../../../framework/modules/identity/mod.ts"
import { AuthService, type AuthServiceContract } from "../../../framework/modules/auth/mod.ts"
import { ApiConflict, ApiForbidden, BearerAuth, CurrentPrincipal, TumaataApi } from "./api.ts"
import { ApprovalHandlers } from "./handlers.ts"

const tenantId = "018f5000-0000-7000-8000-000000000001"
const requestId = "018f5000-0000-7000-8000-000000000002"
const subjectId = "018f5000-0000-7000-8000-000000000003"
const principal = { userAccountId: "approver-user", sessionId: "approver-session" }

const held = "procurement.purchase_order.approve" as const
const notHeld = "procurement.purchase_order.create" as const

const accounts = [
  { id: "approver-user", email: "me@example.test", status: "active" as const },
  {
    id: "018f5000-0000-7000-8000-000000000011",
    email: "sari@example.test",
    status: "active" as const,
  },
  {
    id: "018f5000-0000-7000-8000-000000000012",
    email: "budi@example.test",
    displayName: "Budi Santoso",
    status: "active" as const,
  },
  {
    id: "018f5000-0000-7000-8000-000000000013",
    email: "gone@example.test",
    status: "disabled" as const,
  },
]

const request: ApprovalRequestType = {
  id: requestId,
  tenantId,
  subjectType: "procurement.purchase_order",
  subjectId,
  legalEntityId: null,
  amount: "600.00",
  currency: null,
  converted: null,
  measures: {},
  contributors: [],
  reason: "Purchase order above the approval limit",
  status: "pending",
  requestedBy: "buyer-user",
  decidedBy: null,
  steps: [],
  questions: [],
  takenBack: [],
  decidedAt: null,
  withdrawnAt: null,
  actedOnAt: null,
}

const TestHttpServices = Layer.mergeAll(Path.layer, Etag.layerWeak, HttpPlatform.layer).pipe(
  Layer.provideMerge(FileSystem.layerNoop({})),
)

it.layer(TestHttpServices)("approvals API contracts", (it) => {
  it.effect("lists requests for the caller's tenant and maps decision failures", () =>
    Effect.gen(function* () {
      const observed: unknown[] = []

      const bearer = Layer.succeed(BearerAuth, {
        bearer: (effect) => Effect.provideService(effect, CurrentPrincipal, principal),
      })

      const bearerClient = HttpApiMiddleware.layerClient(
        BearerAuth,
        ({ request: outgoing, next }) =>
          next(HttpClientRequest.bearerToken(outgoing, "approvals-token")),
      )

      const approvals = partial<ApprovalServiceContract>()({
        list: (input: Parameters<ApprovalServiceContract["list"]>[0]) =>
          Effect.sync(() => {
            observed.push(input)

            return [request]
          }),
        personDay: ({ date }: Parameters<ApprovalServiceContract["personDay"]>[0]) =>
          Effect.succeed({
            date,
            decided: [],
            waiting: [request],
            waitingForAnswer: [],
            moreWaiting: false,
          }),
        withdraw: (input: Parameters<ApprovalServiceContract["withdraw"]>[0]) =>
          input.requestId === requestId
            ? Effect.succeed({
                ...request,
                status: "withdrawn" as const,
                withdrawnAt: "2026-12-24T00:00:00.000Z",
              })
            : Effect.fail(
                new ApprovalWithdrawalForbidden({ tenantId, requestId: input.requestId }),
              ),
        decide: (input: Parameters<ApprovalServiceContract["decide"]>[0]) =>
          input.decision === "approve"
            ? Effect.succeed({
                ...request,
                status: "approved" as const,
                decidedBy: "approver-user",
              })
            : Effect.fail(new SelfApprovalForbidden({ tenantId, requestId })),
      })

      const authorization = partial<AuthorizationServiceContract>()({
        authorize: (input: Parameters<AuthorizationServiceContract["authorize"]>[0]) =>
          input.capability === held
            ? Effect.succeed({
                allowed: true as const,
                tenantId,
                capability: held,
                grant: "membership" as const,
              })
            : Effect.fail(new AuthorizationDenied({ tenantId, capability: held })),
        listActiveMemberIds: () => Effect.succeed(accounts.map((account) => account.id)),
      })

      const userAccounts = partial<UserAccountServiceContract>()({
        getByIds: (ids: readonly string[]) =>
          Effect.succeed(accounts.filter((account) => ids.includes(account.id))),
      })

      const tenantDay = partial<AuthServiceContract>()({
        currentTenantDay: () => Effect.succeed({ date: "2027-01-11", timeZone: "Asia/Jakarta" }),
      })

      const handlers = ApprovalHandlers.pipe(
        Layer.provide(Layer.succeed(AuthService, tenantDay)),
        Layer.provide(bearer),
        Layer.provide(Layer.succeed(ApprovalService, approvals)),
        Layer.provide(Layer.succeed(AuthorizationService, authorization)),
        Layer.provide(Layer.succeed(UserAccountService, userAccounts)),
      )

      const client = yield* HttpApiTest.groups(TumaataApi, ["Approvals"]).pipe(
        Effect.provide(Layer.mergeAll(handlers, bearerClient, bearer)),
      )

      const headers = { "x-tenant-id": tenantId }

      assert.deepStrictEqual(
        yield* client.Approvals.listApprovalRequests({ headers, query: { status: "pending" } }),
        [request],
      )
      // SAFETY: the test calls this double only with inputs of the shape it reads.
      const listed = observed.at(-1) as { tenantId: string; status: string; principal: unknown }
      assert.strictEqual(listed.tenantId, tenantId)
      assert.strictEqual(listed.status, "pending")
      assert.deepStrictEqual(listed.principal, principal)

      assert.strictEqual(
        (yield* client.Approvals.decideApprovalRequest({
          params: { id: requestId },
          headers,
          payload: { decision: "approve" },
        })).status,
        "approved",
      )

      const myDay = (query: { readonly date?: string }) =>
        Effect.map(client.Approvals.getMyApprovalDay({ headers, query }), (day) => day.date)

      assert.deepStrictEqual(
        [yield* myDay({}), yield* myDay({ date: "2027-01-05" })],
        ["2027-01-11", "2027-01-05"],
      )

      const withdraw = (id: string) =>
        client.Approvals.withdrawApprovalRequest({ params: { id }, headers })

      assert.strictEqual((yield* withdraw(requestId)).status, "withdrawn")
      assert.instanceOf(yield* Effect.flip(withdraw(subjectId)), ApiForbidden)

      const forbidden = yield* Effect.flip(
        client.Approvals.decideApprovalRequest({
          params: { id: requestId },
          headers,
          payload: { decision: "reject", reason: "Terlalu mahal" },
        }),
      )

      // Whom to hand a capability to: active others, by name, for a holder of that capability only.
      const delegates = (search?: string, capability: typeof held | typeof notHeld = held) =>
        client.Approvals.listApprovalDelegates({
          headers,
          query: search === undefined ? { capability } : { capability, search },
        })

      assert.deepStrictEqual(yield* delegates(), {
        people: [
          { userAccountId: accounts[2]!.id, name: "Budi Santoso", email: "budi@example.test" },
          { userAccountId: accounts[1]!.id, name: "sari@example.test", email: "sari@example.test" },
        ],
        more: false,
      })
      assert.deepStrictEqual(
        (yield* delegates("SARI")).people.map((found) => found.name),
        ["sari@example.test"],
      )
      // A display name is searched as well as the e-mail.
      assert.deepStrictEqual(
        (yield* delegates("santoso")).people.map((found) => found.email),
        ["budi@example.test"],
      )
      assert.instanceOf(yield* Effect.flip(delegates(undefined, notHeld)), ApiForbidden)

      assert.instanceOf(forbidden, ApiConflict)
      assert.strictEqual(forbidden.code, "SelfApprovalForbidden")
    }),
  )
})
