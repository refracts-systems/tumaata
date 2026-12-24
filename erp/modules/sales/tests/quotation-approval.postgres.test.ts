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
import { QuotationApprovalSubject, SalesCapabilities, SalesDocumentService } from "../mod.ts"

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
          assert.strictEqual(yield* send(high.id), "sent")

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
