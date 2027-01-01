import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { AccountingCapabilities } from "../../erp/modules/accounting/mod.ts"
import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import {
  ProcurementCapabilities,
  ProcurementService,
  PurchaseApprovalSubject,
  PurchaseDocumentService,
} from "../../erp/modules/procurement/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import {
  OrderApprovalSubject,
  QuotationApprovalSubject,
  SalesCapabilities,
  SalesDocumentService,
  SalesService,
} from "../../erp/modules/sales/mod.ts"
import { TaxCapabilities } from "../../erp/modules/tax/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { ApprovalCapabilities, ApprovalService } from "../../framework/modules/approvals/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const ana = person("ana")
const ben = person("ben")
const cici = person("cici")

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

const setUp = Effect.fnUntraced(function* (
  client: Parameters<typeof runMigrations>[0],
  kind: "customer" | "supplier",
) {
  yield* runMigrations(client)
  const { tenantId, legalEntityId } = yield* seedErpFixture(client)

  const capabilities = [
    AccountingCapabilities,
    ApprovalCapabilities,
    PartyCapabilities,
    ProcurementCapabilities,
    ProductCapabilities,
    SalesCapabilities,
    TaxCapabilities,
  ].flatMap((owner) => Object.values(owner))

  const grants = [ana, ben, cici].flatMap(({ userAccountId }) =>
    capabilities.map((capability) => ({ userAccountId, tenantId, capability })),
  )

  const relate = Effect.gen(function* () {
    const party = yield* PartyService
    const scope = { principal: ana, tenantId }
    const company = yield* party.create({ ...scope, kind: "organization", name: "PT Mitra" })
    yield* party.assignRole({ ...scope, partyId: company.id, role: kind })

    return yield* party.createRelationship({ ...scope, partyId: company.id, legalEntityId, kind })
  })

  const makeProduct = (code: string) =>
    ProductService.pipe(
      Effect.flatMap((products) =>
        products.createProduct({
          principal: ana,
          tenantId,
          code,
          name: code,
          type: "service",
        }),
      ),
      Effect.map(({ id }) => id),
    )

  return { tenantId, layers: erpChainLayers(client, grants), relate, makeProduct }
})

// [SAL-DRAFT-1] [SAL-DRAFT-2] ADR-0293
it.live.skipIf(databaseUrl === undefined)(
  "repeats and changes a draft order without losing what somebody else wrote or keeping an old approval",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { tenantId, layers, relate, makeProduct } = yield* setUp(client, "customer")

        yield* Effect.gen(function* () {
          const sales = yield* SalesService
          const documents = yield* SalesDocumentService
          const products = yield* ProductService
          const approvals = yield* ApprovalService
          const relationship = yield* relate
          const scope = { principal: ana, tenantId }

          const customer = yield* documents.createPartyCustomer({
            ...scope,
            partyRelationshipId: relationship.id,
            email: "mitra@example.test",
          })

          const paint = yield* makeProduct("CAT")
          const brush = yield* makeProduct("KUAS")
          const orderId = uuidv7()

          const order = {
            ...scope,
            orderId,
            customerId: customer.id,
            currency: "IDR",
            lines: [
              { itemId: paint, quantity: "2", unitPrice: "100.00" },
              { itemId: brush, quantity: "1", unitPrice: "50.00", description: "Tahap 1" },
            ],
          }

          // ---- The same order sent twice, also at the same time, is one order.
          const twice = yield* Effect.all([sales.createOrder(order), sales.createOrder(order)], {
            concurrency: "unbounded",
          })

          assert.deepStrictEqual(
            twice.map(({ id }) => id),
            [orderId, orderId],
          )
          assert.strictEqual((yield* sales.listOrders(scope)).length, 1)
          assert.strictEqual(
            yield* refusal(
              sales.createOrder({ ...order, lines: [{ ...order.lines[0]!, quantity: "3" }] }),
            ),
            "SalesDocumentIdInUse",
          )
          assert.strictEqual(
            yield* refusal(sales.createOrder({ ...order, principal: ben })),
            "SalesDocumentIdInUse",
          )

          // ---- An approval stands for the order as it was.
          yield* approvals.configurePolicy({
            ...scope,
            reason: "Agreed with finance",
            subjectType: OrderApprovalSubject.subjectType,
            steps: [
              {
                above: "100.00",
                approverCapability: SalesCapabilities.quotationDecide,
              },
            ],
          })

          const approve = Effect.fnUntraced(function* (principal: typeof ana, subjectId: string) {
            const request = yield* approvals.getForSubject({
              ...scope,
              subjectType: OrderApprovalSubject.subjectType,
              subjectId,
            })

            return yield* approvals.decide({
              principal,
              tenantId,
              requestId: request!.id,
              decision: "approve",
              reason: "Setuju",
            })
          })

          yield* documents.requestOrderApproval({ ...scope, orderId })
          yield* approve(ben, orderId)

          const read = yield* documents.getOrderDraft({ ...scope, orderId })
          assert.strictEqual(read.revision, 1)
          const [first, second] = read.lines
          yield* documents.recordOrderDate({
            ...scope,
            orderId,
            kind: "requested",
            dueOn: "2027-01-10",
            orderLineIds: [first!.orderLineId],
          })

          // The total stays the same, and the approval still ends: it was about other lines.
          const change = {
            principal: ben,
            tenantId,
            orderId,
            revision: 1,
            lines: [
              { itemId: brush, quantity: "4", unitPrice: "50.00" },
              {
                orderLineId: first!.orderLineId,
                itemId: paint,
                quantity: "1",
                unitPrice: "50.00",
              },
            ],
          }

          const changed = yield* documents.changeOrderDraft(change)
          assert.deepStrictEqual(
            [changed.revision, changed.total, changed.lines.map(({ quantity }) => quantity)],
            [2, "250.00", ["1", "4"]],
          )
          assert.deepStrictEqual(yield* documents.changeOrderDraft(change), changed)
          assert.strictEqual(
            yield* refusal(documents.changeOrderDraft({ ...change, principal: ana })),
            "SalesDraftChanged",
          )
          assert.strictEqual(
            yield* refusal(
              documents.changeOrderDraft({
                ...change,
                revision: 2,
                lines: [{ ...change.lines[1]!, orderLineId: second!.orderLineId }],
              }),
            ),
            "OrderLineNotFound",
          )
          assert.strictEqual(
            yield* refusal(
              documents.changeOrderDraft({ ...change, revision: 2, lines: [change.lines[0]!] }),
            ),
            "OrderLineHasDates",
          )

          const confirm = sales.confirmOrder({
            ...scope,
            orderId,
            commandId: "confirm",
            correlationId: "confirm",
            idempotencyKey: "confirm",
          })

          assert.strictEqual(yield* refusal(confirm), "SalesOrderApprovalRequired")

          // ---- Whoever changed the order does not approve it either.
          yield* documents.requestOrderApproval({ ...scope, orderId })
          assert.strictEqual(yield* refusal(approve(ben, orderId)), "SelfApprovalForbidden")
          yield* approve(cici, orderId)
          assert.strictEqual((yield* confirm).total, "250.00")
          assert.strictEqual(
            yield* refusal(documents.changeOrderDraft({ ...change, revision: 2 })),
            "SalesOrderInvalidState",
          )

          // ---- A quotation: every line is priced again, and a refused one can be corrected.
          const { subjectType } = QuotationApprovalSubject
          yield* approvals.configurePolicy({
            ...scope,
            reason: "Agreed with finance",
            subjectType,
            steps: [
              {
                tests: [{ measure: "discount_percent", above: "10", upTo: null }],
                approverCapability: SalesCapabilities.quotationDecide,
              },
            ],
          })

          const quotationId = uuidv7()
          const quoted = { productId: paint, quantity: "1", listPrice: "100.00", taxCodeId: null }

          const quotation = {
            ...scope,
            quotationId,
            today: "2026-12-01",
            customerId: customer.id,
            currency: "IDR",
            validUntil: "2026-12-31",
            lines: [{ ...quoted, discountPercent: "20" }],
          }

          const drafted = yield* documents.draftQuotation(quotation)
          assert.deepStrictEqual(
            yield* documents.draftQuotation({ ...quotation, today: "2026-12-02" }),
            drafted,
          )
          assert.strictEqual(
            yield* refusal(documents.draftQuotation({ ...quotation, validUntil: "2027-01-31" })),
            "SalesDocumentIdInUse",
          )

          const send = documents.sendQuotation({ ...scope, quotationId })
          assert.strictEqual(yield* refusal(send), "QuotationApprovalRequired")

          const asked = yield* approvals.getForSubject({
            ...scope,
            subjectType,
            subjectId: quotationId,
          })

          yield* approvals.decide({
            principal: ben,
            tenantId,
            requestId: asked!.id,
            decision: "reject",
            reason: "Terlalu tinggi",
          })

          const lower = {
            ...scope,
            quotationId,
            revision: 1,
            today: "2026-12-02",
            validUntil: "2027-01-31",
            lines: [
              { ...quoted, productId: brush, listPrice: "40.00" },
              { ...quoted, discountPercent: "10" },
            ],
          }

          const corrected = yield* documents.changeQuotationDraft(lower)
          assert.deepStrictEqual(
            [
              corrected.revision,
              corrected.quotation.total,
              corrected.quotation.validUntil,
              corrected.quotation.lines.map(({ productId }) => productId),
            ],
            [2, "130.00", "2027-01-31", [brush, paint]],
          )
          assert.deepStrictEqual(yield* documents.changeQuotationDraft(lower), corrected)
          assert.deepStrictEqual(
            yield* documents.getQuotationDraft({ ...scope, quotationId }),
            corrected,
          )
          assert.strictEqual(
            yield* refusal(documents.changeQuotationDraft({ ...lower, validUntil: "2027-02-01" })),
            "SalesDraftChanged",
          )

          // A product that is no longer used stays on the draft and does not come new on another.
          yield* products.changeProduct({
            ...scope,
            productId: brush,
            active: false,
            reason: "Diganti",
          })
          yield* documents.changeQuotationDraft({ ...lower, revision: 2 })
          assert.strictEqual((yield* send).status, "sent")
          assert.strictEqual(
            yield* refusal(documents.changeQuotationDraft({ ...lower, revision: 3 })),
            "QuotationInvalidState",
          )

          // ---- What the customer accepted is not changed in its order.
          yield* documents.acceptQuotation({ ...scope, quotationId, today: "2026-12-03" })
          const converted = yield* documents.convertQuotation({ ...scope, quotationId })
          assert.strictEqual(
            yield* refusal(
              documents.changeOrderDraft({
                ...scope,
                orderId: converted.orderId,
                revision: 1,
                lines: [{ itemId: paint, quantity: "1", unitPrice: "1.00" }],
              }),
            ),
            "OrderFollowsQuotation",
          )
        }).pipe(Effect.provide(layers))
      }),
    ),
  60_000,
)

// [PRC-DRAFT-2] [PRC-DRAFT-3] ADR-0293
it.live.skipIf(databaseUrl === undefined)(
  "repeats and changes a draft purchase order, and asks for its approval again",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { tenantId, layers, relate, makeProduct } = yield* setUp(client, "supplier")

        yield* Effect.gen(function* () {
          const purchases = yield* PurchaseDocumentService
          const procurement = yield* ProcurementService
          const approvals = yield* ApprovalService
          const relationship = yield* relate
          const scope = { principal: ana, tenantId }

          const supplier = yield* procurement.createSupplierAccount({
            ...scope,
            supplierRelationshipId: relationship.id,
          })

          const paint = yield* makeProduct("CAT")
          const brush = yield* makeProduct("KUAS")

          yield* approvals.configurePolicy({
            ...scope,
            reason: "Agreed with finance",
            subjectType: PurchaseApprovalSubject,
            steps: [
              {
                above: "100.00",
                approverCapability: ProcurementCapabilities.purchaseOrderConfirm,
              },
            ],
          })

          const purchaseOrderId = uuidv7()

          const order = {
            ...scope,
            purchaseOrderId,
            supplierAccountId: supplier.id,
            currency: "IDR",
            lines: [
              { productId: paint, quantity: "2", unitPrice: "100.00" },
              { productId: brush, quantity: "1", unitPrice: "50.00", description: "Tahap 1" },
            ],
          }

          const twice = yield* Effect.all(
            [purchases.draftPurchaseOrder(order), purchases.draftPurchaseOrder(order)],
            { concurrency: "unbounded" },
          )

          assert.deepStrictEqual(twice[0], twice[1])
          assert.strictEqual(twice[0].approval?.status, "pending")
          assert.strictEqual(
            yield* refusal(purchases.draftPurchaseOrder({ ...order, lines: [order.lines[0]!] })),
            "PurchaseDocumentIdInUse",
          )

          const decide = (principal: typeof ana, requestId: string) =>
            approvals.decide({
              principal,
              tenantId,
              requestId,
              decision: "approve",
              reason: "Setuju",
            })

          yield* decide(ben, twice[0].approval!.id)
          const read = yield* purchases.getPurchaseDraft({ ...scope, purchaseOrderId })
          const [first, second] = read.lines

          // ---- Two lines trade places, and the total stays the same.
          const change = {
            principal: cici,
            tenantId,
            purchaseOrderId,
            revision: 1,
            currency: "IDR",
            lines: [
              {
                purchaseOrderLineId: second!.purchaseOrderLineId,
                productId: brush,
                quantity: "3",
                unitPrice: "50.00",
              },
              {
                purchaseOrderLineId: first!.purchaseOrderLineId,
                productId: paint,
                quantity: "1",
                unitPrice: "100.00",
              },
            ],
          }

          const changed = yield* purchases.changePurchaseDraft(change)
          assert.deepStrictEqual(
            [
              changed.draft.revision,
              changed.draft.total,
              changed.draft.lines.map(({ purchaseOrderLineId }) => purchaseOrderLineId),
              changed.approval?.status,
            ],
            [2, "250.00", [second!.purchaseOrderLineId, first!.purchaseOrderLineId], "pending"],
          )
          assert.notStrictEqual(changed.approval?.id, twice[0].approval?.id)
          assert.deepStrictEqual(yield* purchases.changePurchaseDraft(change), changed)
          assert.strictEqual(
            yield* refusal(purchases.changePurchaseDraft({ ...change, principal: ana })),
            "PurchaseDraftChanged",
          )

          const release = purchases.releasePurchaseOrder({
            ...scope,
            purchaseOrderId,
            idempotencyKey: "release",
          })

          assert.strictEqual(yield* refusal(release), "PurchaseOrderApprovalRequired")
          assert.strictEqual(
            yield* refusal(decide(cici, changed.approval!.id)),
            "SelfApprovalForbidden",
          )

          // ---- A day that was recorded keeps its line.
          yield* purchases.recordPurchaseDate({
            ...scope,
            purchaseOrderId,
            kind: "requested",
            dueOn: "2027-01-10",
            purchaseOrderLineIds: [first!.purchaseOrderLineId],
          })

          assert.strictEqual(
            yield* refusal(
              purchases.changePurchaseDraft({
                ...change,
                revision: 2,
                lines: [change.lines[0]!],
              }),
            ),
            "PurchaseLineHasDates",
          )

          // ---- Below the limit nothing is asked any more, and the open request is gone.
          const small = yield* purchases.changePurchaseDraft({
            ...change,
            revision: 2,
            lines: [{ ...change.lines[1]!, unitPrice: "90.00" }],
          })

          assert.deepStrictEqual([small.draft.total, small.approval], ["90.00", null])
          assert.strictEqual((yield* release).status, "confirmed")
          assert.strictEqual(
            yield* refusal(purchases.getPurchaseDraft({ ...scope, purchaseOrderId })),
            "PurchaseOrderInvalidState",
          )
        }).pipe(Effect.provide(layers))
      }),
    ),
  60_000,
)
