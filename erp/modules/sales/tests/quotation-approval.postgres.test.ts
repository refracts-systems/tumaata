import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import {
  ApprovalCapabilities,
  ApprovalService,
} from "../../../../framework/modules/approvals/mod.ts"
import { runMigrations } from "../../../../framework/platform/mod.ts"
import { seedErpFixture } from "../../../../tests/support/erp-fixture.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { PartyCapabilities, PartyService } from "../../party/mod.ts"
import { ProductCapabilities, ProductService } from "../../product/mod.ts"
import { addDays, uuidv7 } from "../../../../framework/foundation/mod.ts"
import {
  OrderApprovalSubject,
  QuotationApprovalSubject,
  SalesCapabilities,
  SalesDocumentService,
  SalesService,
} from "../mod.ts"
import { impliedDiscount } from "../src/order-approval.ts"

const databaseUrl = process.env["DATABASE_URL"]
const seller = { userAccountId: "discount-seller", sessionId: "discount-seller-session" }
const manager = { userAccountId: "discount-manager", sessionId: "discount-manager-session" }

// [SAL-QUOT-4] ADR-0195
it.effect.skipIf(databaseUrl === undefined)(
  "sends a quotation with a high discount only after someone else approved that discount",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const grants = [seller, manager].flatMap(({ userAccountId }) =>
          [
            ...Object.values(PartyCapabilities),
            ...Object.values(ProductCapabilities),
            ...Object.values(SalesCapabilities),
            ...Object.values(ApprovalCapabilities),
          ].map((capability) => ({ userAccountId, tenantId, capability })),
        )

        yield* Effect.gen(function* () {
          const party = yield* PartyService
          const products = yield* ProductService
          const documents = yield* SalesDocumentService
          const approvals = yield* ApprovalService
          const scope = { principal: seller, tenantId }
          const { subjectType } = QuotationApprovalSubject

          const buyer = yield* party.create({ ...scope, kind: "organization", name: "PT Buyer" })
          yield* party.assignRole({ ...scope, partyId: buyer.id, role: "customer" })

          const relationship = yield* party.createRelationship({
            ...scope,
            partyId: buyer.id,
            legalEntityId,
            kind: "customer",
          })

          const customer = yield* documents.createPartyCustomer({
            ...scope,
            partyRelationshipId: relationship.id,
            email: "buyer@example.test",
          })

          const widget = yield* products.createProduct({
            ...scope,
            code: "WIDGET",
            name: "Widget",
            type: "stockable",
          })

          const draft = (...discounts: ReadonlyArray<string>) =>
            documents.draftQuotation({
              ...scope,
              today: "2026-10-01",
              customerId: customer.id,
              currency: "IDR",
              validUntil: "2026-12-31",
              lines: discounts.map((discountPercent) => ({
                productId: widget.id,
                quantity: "1",
                listPrice: "100.00",
                discountPercent,
                taxCodeId: null,
              })),
            })

          const send = (quotationId: string) =>
            documents.sendQuotation({ ...scope, quotationId }).pipe(
              Effect.map(({ status }): string => status),
              Effect.catchTag("QuotationApprovalRequired", ({ status }) =>
                Effect.succeed(`needs: ${status}`),
              ),
            )

          const requestOf = (quotationId: string) =>
            approvals.getForSubject({ ...scope, subjectType, subjectId: quotationId })

          // Without a policy nothing is asked.
          assert.strictEqual(yield* send((yield* draft("90")).id), "sent")

          yield* approvals.configurePolicy({
            reason: "Agreed with finance",
            ...scope,
            subjectType,
            steps: [
              {
                tests: [{ measure: "discount_percent", above: "10", upTo: null }],
                approverCapability: SalesCapabilities.quotationDecide,
              },
            ],
          })

          assert.strictEqual(yield* send((yield* draft("10", "0")).id), "sent")

          const high = yield* draft("5", "12.5")
          assert.strictEqual(yield* send(high.id), "needs: pending")
          assert.strictEqual(yield* send(high.id), "needs: pending")

          const request = (yield* requestOf(high.id))!
          assert.deepStrictEqual(
            [request.amount, request.measures, request.legalEntityId],
            [high.total, { discount_percent: "12.50" }, legalEntityId],
          )

          const decide = (
            principal: typeof seller,
            requestId: string,
            decision: "approve" | "reject",
          ) =>
            approvals.decide({
              principal,
              tenantId,
              requestId,
              decision,
              reason: "Target bulan ini",
            })

          const own = yield* Effect.flip(decide(seller, request.id, "approve"))
          assert.strictEqual(own._tag, "SelfApprovalForbidden")

          const approved = yield* decide(manager, request.id, "approve")
          assert.strictEqual(approved.steps[0]?.decisionReason, "Target bulan ini")

          const undo = approvals.takeBackDecision({
            principal: manager,
            tenantId,
            requestId: request.id,
          })

          yield* undo
          assert.strictEqual(yield* send(high.id), "needs: pending")
          yield* decide(manager, request.id, "approve")
          assert.strictEqual(yield* send(high.id), "sent")
          assert.strictEqual((yield* Effect.flip(undo))._tag, "ApprovalDecisionUsed")

          // A rejected quotation stays a draft.
          const refused = yield* draft("50")
          yield* send(refused.id)
          yield* decide(manager, (yield* requestOf(refused.id))!.id, "reject")
          assert.strictEqual(yield* send(refused.id), "needs: rejected")

          // An approval of another discount does not stand for this one.
          const other = yield* draft("20")
          yield* send(other.id)
          yield* decide(manager, (yield* requestOf(other.id))!.id, "approve")
          yield* Effect.promise(
            () => client`
              update approvals.approval_requests set measures = '{"discount_percent": "15.00"}'
              where subject_id = ${other.id}
            `,
          )
          assert.strictEqual(yield* send(other.id), "needs: approved")
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  60_000,
)

// [SAL-ORDER-4] ADR-0214
it("names the discount that a quotation would have named", () => {
  assert.deepStrictEqual(
    [
      impliedDiscount("100.00", "87.50"),
      impliedDiscount("99.99", "89.99"),
      impliedDiscount("99.99", "89.98"),
      impliedDiscount("100.00", "120.00"),
      impliedDiscount("0.00", "0.00"),
      impliedDiscount("50.00", "0.00"),
    ],
    ["12.50", "10.00", "10.01", "0.00", "0.00", "100.00"],
  )
})

// [SAL-ORDER-4] ADR-0214
it.effect.skipIf(databaseUrl === undefined)(
  "confirms an order without a quotation only after someone else approved its discount",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const grants = [seller, manager].flatMap(({ userAccountId }) =>
          [
            ...Object.values(PartyCapabilities),
            ...Object.values(ProductCapabilities),
            ...Object.values(SalesCapabilities),
            ...Object.values(ApprovalCapabilities),
          ].map((capability) => ({ userAccountId, tenantId, capability })),
        )

        yield* Effect.gen(function* () {
          const party = yield* PartyService
          const products = yield* ProductService
          const documents = yield* SalesDocumentService
          const sales = yield* SalesService
          const approvals = yield* ApprovalService
          const scope = { principal: seller, tenantId }
          const { subjectType } = OrderApprovalSubject
          // The test clock stands at the start of its time, and a draft reads the prices of that day.
          const today = "1970-01-01"

          const buyer = yield* party.create({ ...scope, kind: "organization", name: "PT Buyer" })
          yield* party.assignRole({ ...scope, partyId: buyer.id, role: "customer" })

          const { id: partyRelationshipId } = yield* party.createRelationship({
            ...scope,
            partyId: buyer.id,
            legalEntityId,
            kind: "customer",
          })

          const customer = yield* documents.createPartyCustomer({
            ...scope,
            partyRelationshipId,
            email: "buyer@example.test",
          })

          const product = (code: string) =>
            products
              .createProduct({ ...scope, code, name: code, type: "service" })
              .pipe(Effect.map(({ id }) => id))

          const widget = yield* product("WIDGET")
          const custom = yield* product("CUSTOM")

          const list = yield* documents.createPriceList({ ...scope, name: "Umum", currency: "IDR" })

          yield* documents.setPrice({
            ...scope,
            priceListId: list.id,
            productId: widget,
            unitPrice: "100.00",
            effectiveFrom: today,
            today,
          })
          yield* documents.assignCustomerPriceList({
            ...scope,
            customerId: customer.id,
            priceListId: list.id,
          })

          const draft = (...lines: ReadonlyArray<readonly [itemId: string, unitPrice: string]>) =>
            sales
              .createOrder({
                ...scope,
                customerId: customer.id,
                currency: "IDR",
                lines: lines.map(([itemId, unitPrice]) => ({ itemId, quantity: "1", unitPrice })),
              })
              .pipe(Effect.map(({ id }) => id))

          const confirm = (orderId: string) =>
            sales
              .confirmOrder({
                ...scope,
                orderId,
                commandId: uuidv7(),
                correlationId: uuidv7(),
                idempotencyKey: `confirm-${orderId}`,
              })
              .pipe(
                Effect.map(({ status }): string => status),
                Effect.catchTag("SalesOrderApprovalRequired", ({ status }) =>
                  Effect.succeed(`needs: ${status}`),
                ),
              )

          const ask = (orderId: string) =>
            documents
              .requestOrderApproval({ ...scope, orderId })
              .pipe(
                Effect.map(({ status, discountPercent, priceBasis }) => [
                  status,
                  discountPercent,
                  priceBasis,
                ]),
              )

          // Without a policy nothing is asked.
          assert.strictEqual(yield* confirm(yield* draft([widget, "10.00"])), "confirmed")

          yield* approvals.configurePolicy({
            reason: "Agreed with finance",
            ...scope,
            subjectType,
            steps: [
              {
                tests: [{ measure: "discount_percent", above: "10", upTo: null }],
                approverCapability: SalesCapabilities.quotationDecide,
              },
              {
                tests: [{ measure: "price_basis", oneOf: ["unlisted"] }],
                approverCapability: SalesCapabilities.creditLimitConfigure,
              },
            ],
          })

          const small = yield* draft([widget, "90.00"])
          assert.deepStrictEqual(yield* ask(small), [null, "10.00", "listed"])
          assert.strictEqual(yield* confirm(small), "confirmed")

          // ---- A refusal leaves nothing behind; asking is its own step.
          const high = yield* draft([widget, "100.00"], [widget, "80.00"])
          assert.strictEqual(yield* confirm(high), "needs: missing")
          assert.isNull(yield* approvals.getForSubject({ ...scope, subjectType, subjectId: high }))
          assert.deepStrictEqual(yield* ask(high), ["pending", "20.00", "listed"])
          assert.deepStrictEqual(yield* ask(high), ["pending", "20.00", "listed"])
          assert.strictEqual(yield* confirm(high), "needs: pending")

          const decide = (principal: typeof seller, subjectId: string) =>
            Effect.gen(function* () {
              const request = yield* approvals.getForSubject({ ...scope, subjectType, subjectId })

              return yield* approvals.decide({
                principal,
                tenantId,
                requestId: request!.id,
                decision: "approve",
              })
            })

          assert.strictEqual(
            (yield* Effect.flip(decide(seller, high)))._tag,
            "SelfApprovalForbidden",
          )
          const { id: requestId } = yield* decide(manager, high)
          const undo = approvals.takeBackDecision({ principal: manager, tenantId, requestId })
          yield* undo
          assert.strictEqual(yield* confirm(high), "needs: pending")
          yield* decide(manager, high)
          assert.strictEqual(yield* confirm(high), "confirmed")
          assert.strictEqual((yield* Effect.flip(undo))._tag, "ApprovalDecisionUsed")
          assert.strictEqual((yield* Effect.flip(ask(high)))._tag, "SalesOrderInvalidState")

          // ---- A price that nothing can be compared with is not a discount of zero.
          const unlisted = yield* draft([custom, "5.00"], [widget, "100.00"])
          assert.deepStrictEqual(yield* ask(unlisted), ["pending", "0.00", "unlisted"])

          // ---- Whoever drafted it does not approve it when somebody else asks.
          const other = yield* draft([widget, "50.00"])
          yield* documents.requestOrderApproval({ principal: manager, tenantId, orderId: other })
          assert.strictEqual(
            (yield* Effect.flip(decide(seller, other)))._tag,
            "SelfApprovalForbidden",
          )

          // ---- An order from a quotation was reviewed before the quotation was sent (SAL-QUOT-4).
          const { id: quotationId } = yield* documents.draftQuotation({
            ...scope,
            today,
            customerId: customer.id,
            currency: "IDR",
            validUntil: addDays(today, 10),
            lines: [{ productId: widget, quantity: "1", discountPercent: "50", taxCodeId: null }],
          })

          yield* documents.sendQuotation({ ...scope, quotationId })
          yield* documents.acceptQuotation({ ...scope, today, quotationId })
          const { orderId } = yield* documents.convertQuotation({ ...scope, quotationId })
          assert.deepStrictEqual(yield* ask(orderId), [null, "50.00", "quotation"])
          assert.strictEqual(yield* confirm(orderId), "confirmed")

          // Naming a quotation does not lend its review to other prices.
          const named = yield* sales.createOrder({
            ...scope,
            customerId: customer.id,
            quotationId,
            lines: [{ itemId: widget, quantity: "1", unitPrice: "1.00" }],
          })

          assert.strictEqual(yield* confirm(named.id), "needs: missing")
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 120_000 },
)
