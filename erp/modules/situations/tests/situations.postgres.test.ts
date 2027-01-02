import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as TestClock from "effect/testing/TestClock"

import { uuidv7 } from "../../../../framework/foundation/mod.ts"
import {
  ApprovalCapabilities,
  ApprovalService,
} from "../../../../framework/modules/approvals/mod.ts"
import { addFixtureBillingAddress, seedErpFixture } from "../../../../tests/support/erp-fixture.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { postgresConstraint } from "../../../../tests/support/postgres-error.ts"
import { AccountingCapabilities, GeneralLedgerService } from "../../accounting/mod.ts"
import { BillingCapabilities, BillingService } from "../../billing/mod.ts"
import { InventoryCapabilities, StockKeepingService } from "../../inventory/mod.ts"
import { PartyCapabilities, PartyService } from "../../party/mod.ts"
import { ProductCapabilities, ProductService } from "../../product/mod.ts"
import {
  ProcurementCapabilities,
  ProcurementService,
  PurchaseDocumentService,
} from "../../procurement/mod.ts"
import { SalesCapabilities, SalesDocumentService, SalesService } from "../../sales/mod.ts"
import { SettlementCapabilities } from "../../settlement/mod.ts"
import { TaxCapabilities } from "../../tax/mod.ts"
import { LegalEntitySituationTypes, SituationsCapabilities, SituationsService } from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const ops = person("sit-ops")
const watcher = person("sit-watcher")
const buyerWatcher = person("sit-buyer-watcher")
const owner = person("sit-owner")
const supervisor = person("sit-supervisor")
const outsider = person("sit-outsider")
const clerk = person("sit-clerk")

const at = (date: string) => TestClock.setTime(Date.parse(`${date}T03:00:00.000Z`))

it.effect.skipIf(databaseUrl === undefined)(
  "detects three kinds of situation, escalates by working days, follows, and assigns in bulk",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const [warehouse] = yield* Effect.promise(
          () => client<{ id: string }[]>`
            insert into inventory.warehouses (tenant_id, legal_entity_id, name)
            values (${tenantId}, ${legalEntityId}, 'Main') returning id
          `,
        )

        const everything = [
          ...Object.values(AccountingCapabilities),
          ...Object.values(ApprovalCapabilities),
          ...Object.values(BillingCapabilities),
          ...Object.values(InventoryCapabilities),
          ...Object.values(PartyCapabilities),
          ...Object.values(ProcurementCapabilities),
          ...Object.values(ProductCapabilities),
          ...Object.values(SalesCapabilities),
          ...Object.values(SettlementCapabilities),
          ...Object.values(SituationsCapabilities),
          ...Object.values(TaxCapabilities),
        ]

        const grant = (who: ReturnType<typeof person>, capabilities: ReadonlyArray<string>) =>
          capabilities.map((capability) => ({
            userAccountId: who.userAccountId,
            tenantId,
            capability,
          }))

        const grants = [
          ...grant(ops, everything),
          ...grant(watcher, [SituationsCapabilities.situationRead]),
          ...grant(buyerWatcher, [SituationsCapabilities.situationRead]),
          ...grant(owner, [SituationsCapabilities.flowOwn, SituationsCapabilities.situationRead]),
          ...grant(supervisor, [SituationsCapabilities.flowSupervise]),
          ...grant(clerk, [SituationsCapabilities.situationRead, BillingCapabilities.documentRead]),
        ]

        yield* Effect.gen(function* () {
          const ledger = yield* GeneralLedgerService
          const party = yield* PartyService
          const products = yield* ProductService
          const stock = yield* StockKeepingService
          const salesDocuments = yield* SalesDocumentService
          const sales = yield* SalesService
          const procurement = yield* ProcurementService
          const purchasing = yield* PurchaseDocumentService
          const billing = yield* BillingService
          const approvals = yield* ApprovalService
          const situations = yield* SituationsService
          const scope = { principal: ops, tenantId }

          const detect = (when: string) =>
            situations.detect({ ...scope, legalEntityId, at: `${when}Z` })

          const advance = (when: string) =>
            situations.advanceEscalations({ ...scope, legalEntityId, at: `${when}Z` })

          const open = () =>
            situations
              .list({ ...scope, status: "open" })
              .pipe(Effect.map((rows) => new Map(rows.map((row) => [row.type, row]))))

          yield* at("2026-09-01")
          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })

          // ---- Data behind the three detections.
          const widget = yield* products.createProduct({
            ...scope,
            code: "WIDGET",
            name: "Widget",
            type: "stockable",
          })

          yield* stock.registerProductItem({ ...scope, productId: widget.id })

          const buyer = yield* party.create({ ...scope, kind: "organization", name: "PT Pembeli" })
          yield* addFixtureBillingAddress(scope, buyer.id)

          yield* party.assignRole({ ...scope, partyId: buyer.id, role: "customer" })

          const customerRelationship = yield* party.createRelationship({
            ...scope,
            partyId: buyer.id,
            legalEntityId,
            kind: "customer",
          })

          const customer = yield* salesDocuments.createPartyCustomer({
            ...scope,
            partyRelationshipId: customerRelationship.id,
            email: "finance@pembeli.test",
          })

          // A receivable: delivered and invoiced in September, never paid.
          yield* at("2026-09-03")

          const order = yield* sales.createOrder({
            ...scope,
            customerId: customer.id,
            currency: "IDR",
            lines: [{ itemId: widget.id, quantity: "10", unitPrice: "10.00" }],
          })

          yield* sales.confirmOrder({
            ...scope,
            orderId: order.id,
            commandId: uuidv7(),
            correlationId: uuidv7(),
            idempotencyKey: `confirm-${order.id}`,
          })

          const lineId = (yield* salesDocuments.getFulfillment({ ...scope, orderId: order.id }))
            .lines[0]!.orderLineId

          yield* salesDocuments.recordDelivery({
            ...scope,
            orderId: order.id,
            warehouseId: warehouse!.id,
            deliveryDate: "2026-09-05",
            lines: [{ orderLineId: lineId, quantity: "10" }],
          })

          const invoice = yield* billing.invoiceSalesOrder({
            ...scope,
            orderId: order.id,
            invoiceDate: "2026-09-06",
          })

          // A supplier bill that differs from what was received: 5 received at 6.00, billed at 7.00.
          const vendor = yield* party.create({ ...scope, kind: "organization", name: "PT Pemasok" })
          yield* party.assignRole({ ...scope, partyId: vendor.id, role: "supplier" })

          const supplierRelationship = yield* party.createRelationship({
            ...scope,
            partyId: vendor.id,
            legalEntityId,
            kind: "supplier",
          })

          const supplier = yield* procurement.createSupplierAccount({
            ...scope,
            supplierRelationshipId: supplierRelationship.id,
          })

          yield* purchasing.setSupplierPrice({
            ...scope,
            supplierAccountId: supplier.id,
            productId: widget.id,
            currency: "IDR",
            unitPrice: "6.00",
          })

          const drafted = yield* purchasing.draftPurchaseOrder({
            ...scope,
            supplierAccountId: supplier.id,
            currency: "IDR",
            lines: [{ productId: widget.id, quantity: "5" }],
          })

          const released = yield* purchasing.releasePurchaseOrder({
            ...scope,
            purchaseOrderId: drafted.purchaseOrderId,
            idempotencyKey: `release-${drafted.purchaseOrderId}`,
          })

          const purchaseLineId = released.lines[0]!.purchaseOrderLineId

          yield* purchasing.receiveValued({
            ...scope,
            purchaseOrderId: drafted.purchaseOrderId,
            warehouseId: warehouse!.id,
            receiptDate: "2026-09-10",
            lines: [{ purchaseOrderLineId: purchaseLineId, quantity: "5" }],
          })

          const bill = yield* billing.billPurchaseOrder({
            ...scope,
            purchaseOrderId: drafted.purchaseOrderId,
            billDate: "2026-09-12",
            supplierReference: "SUP-1",
            lines: [{ purchaseOrderLineId: purchaseLineId, quantity: "5", unitPrice: "7.00" }],
          })

          // An approval request nobody has taken.
          yield* approvals.configurePolicy({
            reason: "Agreed with finance",
            ...scope,
            subjectType: "test.waiting",
            threshold: "100.00",
            approverCapability: "procurement.purchase_order.approve",
          })

          const waiting = yield* approvals.submit({
            principal: person("sit-requester"),
            tenantId,
            subjectType: "test.waiting",
            subjectId: uuidv7(),
            legalEntityId: null,
            amount: "300.00",
            currency: null,
            reason: "order",
          })

          // The due time follows the database clock, not the test clock. Set it to the test
          // clock's day so that being late does not depend on the real date.
          yield* Effect.promise(
            () => client`
              update approvals.approval_request_steps set due_at = '2026-09-07T03:00:00Z'
              where request_id = ${waiting.id}
            `,
          )

          // ---- Calendar: Monday to Friday, and one listed holiday.
          const calendar = yield* situations.configureCalendar({
            ...scope,
            legalEntityId,
            weekdays: [1, 2, 3, 4, 5],
            nonWorkingDays: [{ day: "2026-12-15", name: "Cuti bersama" }],
          })

          assert.deepStrictEqual(calendar.nonWorkingDays, [
            { day: "2026-12-15", name: "Cuti bersama" },
          ])

          assert.strictEqual(
            (yield* Effect.flip(
              situations.configureCalendar({
                ...scope,
                legalEntityId,
                weekdays: [],
                nonWorkingDays: [],
              }),
            ))._tag,
            "CalendarInvalid",
          )

          // ---- Following needs the right to read.
          assert.strictEqual(
            (yield* Effect.flip(
              situations.follow({ principal: outsider, tenantId, flowType: "receivable_overdue" }),
            ))._tag,
            "FollowNotAllowed",
          )

          const followed = yield* situations.follow({
            principal: watcher,
            tenantId,
            flowType: "receivable_overdue",
          })

          // Following twice is one subscription.
          assert.strictEqual(
            (yield* situations.follow({
              principal: watcher,
              tenantId,
              flowType: "receivable_overdue",
            })).id,
            followed.id,
          )

          // A business flow covers its situation types; one of them followed as well is told once.
          const flow = yield* situations.follow({
            principal: watcher,
            tenantId,
            flowType: "order_to_cash",
          })

          assert.strictEqual(flow.flowType, "order_to_cash")

          yield* situations.follow({
            principal: buyerWatcher,
            tenantId,
            flowType: "procure_to_pay",
          })

          // No worker has scheduled a detector: the empty list proves nothing yet.
          assert.deepStrictEqual(
            yield* situations.detectionTimes({ ...scope, legalEntityId }),
            LegalEntitySituationTypes.map((type) => ({
              type,
              lastRunAt: null,
              nextRunAt: null,
            })),
          )

          // ---- Detect (Thursday 2026-12-10): three situations open, and again opens nothing.
          const first = yield* detect("2026-12-10T09:00:00.000")

          assert.deepStrictEqual(
            first.outcomes.map((outcome) => [outcome.type, outcome.status, outcome.opened]),
            [
              ["receivable_overdue", "ran", 1],
              ["bill_mismatch", "ran", 1],
              ["approval_waiting", "ran", 1],
              ["application_report", "ran", 0],
              ["payment_promise_broken", "denied", 0],
              ["recall_quiet", "denied", 0],
              ["lot_date_near", "ran", 0],
              ["arrival_late", "ran", 0],
              ["delivery_difference", "ran", 0],
              ["return_waiting", "ran", 0],
              ["delivery_late", "ran", 0],
              ["payee_account_unconfirmed", "ran", 0],
              // The account may not read tickets here, and one denied source stops no other.
              ["ticket_response_deadline", "denied", 0],
              ["ticket_resolution_deadline", "denied", 0],
              ["allowance_used", "denied", 0],
            ],
          )

          const again = yield* detect("2026-12-10T09:00:00.000")
          assert.deepStrictEqual(
            again.outcomes.map((outcome) => outcome.opened),
            [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
          )

          const situationsNow = yield* open()
          assert.strictEqual(situationsNow.size, 3)

          const receivable = situationsNow.get("receivable_overdue")!
          const mismatch = situationsNow.get("bill_mismatch")!
          const approval = situationsNow.get("approval_waiting")!

          assert.strictEqual(receivable.subjectId, invoice.id)
          assert.strictEqual(receivable.severity, "high")
          assert.strictEqual(mismatch.subjectId, bill.id)
          assert.strictEqual(mismatch.severity, "medium")
          assert.strictEqual(approval.subjectId, waiting.id)
          assert.strictEqual(approval.severity, "high")

          // Due after one working day for high (Friday), two for medium (Monday).
          assert.strictEqual(receivable.escalationDueAt, "2026-12-11T09:00:00.000Z")
          assert.strictEqual(mismatch.escalationDueAt, "2026-12-14T09:00:00.000Z")

          // The follower of the flow was told once; nobody else was.
          const told = (who: ReturnType<typeof person>) =>
            situations.listInbox({ principal: who, tenantId })

          assert.deepStrictEqual(
            (yield* told(watcher)).map((item) => [
              item.kind,
              item.situationId,
              item.situationType,
              item.subjectType,
              item.subjectId,
            ]),
            [
              [
                "opened",
                receivable.id,
                "receivable_overdue",
                "billing.customer_invoice",
                receivable.subjectId,
              ],
            ],
          )

          assert.deepStrictEqual(yield* told(owner), [])
          assert.deepStrictEqual(
            (yield* told(buyerWatcher)).map((item) => item.situationType).toSorted(),
            ["approval_waiting", "bill_mismatch"],
          )

          // ---- Each open situation has one fixed next step on its own subject (ADR-0178).
          const allThree = [receivable.id, mismatch.id, approval.id]

          const suggested = (who: ReturnType<typeof person>) =>
            situations
              .suggestNextSteps({ principal: who, tenantId, situationIds: allThree })
              .pipe(
                Effect.map((steps) =>
                  steps
                    .map((step) => `${step.basis.type}:${step.target.type}:${step.target.id}`)
                    .toSorted(),
                ),
              )

          const before = yield* open()

          assert.deepStrictEqual(
            yield* suggested(ops),
            [
              `approval_waiting:approvals.request:${waiting.id}`,
              `bill_mismatch:billing.supplier_bill_variance:${mismatch.subjectId}`,
              `receivable_overdue:billing.customer_invoice:${receivable.subjectId}`,
            ].toSorted(),
          )

          // Suggesting is advice: no situation changed.
          assert.deepStrictEqual(yield* open(), before)

          // Only what the caller may read: a billing clerk sees the two billing steps, a reader of
          // situations alone sees none, and someone who cannot read situations is refused.
          assert.deepStrictEqual(
            yield* suggested(clerk),
            [
              `bill_mismatch:billing.supplier_bill_variance:${mismatch.subjectId}`,
              `receivable_overdue:billing.customer_invoice:${receivable.subjectId}`,
            ].toSorted(),
          )

          assert.deepStrictEqual(yield* suggested(watcher), [])
          assert.strictEqual(
            (yield* Effect.flip(suggested(supervisor)))._tag,
            "AuthorizationDenied",
          )

          // An unknown id gets no suggestion rather than an error.
          assert.deepStrictEqual(
            yield* situations.suggestNextSteps({ ...scope, situationIds: [uuidv7()] }),
            [],
          )

          // "Take it" is the assign command, and needs its permission.
          assert.strictEqual(
            (yield* Effect.flip(
              situations.assign({
                principal: clerk,
                tenantId,
                situationIds: [receivable.id],
                ownerId: owner.userAccountId,
              }),
            ))._tag,
            "AuthorizationDenied",
          )

          // ---- Each open situation has its escalation run scheduled at its due time (ADR-0129).
          const runs = yield* Effect.promise(
            () => client<{ correlation_id: string; scheduled_at: Date; status: string }[]>`
              select correlation_id, scheduled_at, status::text from process.jobs
              where tenant_id = ${tenantId} and job_type = 'situations.escalation.advance'
            `,
          )

          assert.deepStrictEqual(
            runs
              .map((run) => `${run.correlation_id}:${new Date(run.scheduled_at).toISOString()}`)
              .toSorted(),
            [receivable, mismatch, approval]
              .map((situation) => `${situation.id}:${situation.escalationDueAt}`)
              .toSorted(),
          )

          // ---- Escalation: nothing before it is due.
          assert.strictEqual((yield* advance("2026-12-10T15:00:00.000")).escalated, 0)

          // Friday: the two high ones go to the flow owner, who is told; the medium one waits.
          assert.strictEqual((yield* advance("2026-12-11T10:00:00.000")).escalated, 2)
          assert.strictEqual((yield* advance("2026-12-11T10:00:00.000")).escalated, 0)

          const afterFriday = yield* open()
          assert.strictEqual(afterFriday.get("receivable_overdue")!.escalationLevel, 1)
          assert.strictEqual(afterFriday.get("approval_waiting")!.escalationLevel, 1)
          assert.strictEqual(afterFriday.get("bill_mismatch")!.escalationLevel, 0)

          // Escalating never assigns.
          assert.strictEqual(afterFriday.get("receivable_overdue")!.ownerId, null)

          assert.deepStrictEqual(
            (yield* told(owner)).map((item) => item.kind),
            ["escalated", "escalated"],
          )

          assert.deepStrictEqual(yield* told(supervisor), [])

          // The follower is also told of the escalation of what they follow.
          assert.deepStrictEqual((yield* told(watcher)).map((item) => item.kind).toSorted(), [
            "escalated",
            "opened",
          ])

          // Monday: the medium one is due (the weekend does not count).
          assert.strictEqual((yield* advance("2026-12-14T10:00:00.000")).escalated, 1)

          // The holiday is skipped: two working days after Friday are Monday and Wednesday (Tuesday
          // the 15th is listed), so the supervisor is due Wednesday, not Tuesday.
          assert.strictEqual((yield* advance("2026-12-15T10:00:00.000")).escalated, 0)
          assert.strictEqual((yield* advance("2026-12-16T10:00:00.000")).escalated, 2)

          const afterSecond = yield* open()
          assert.strictEqual(afterSecond.get("receivable_overdue")!.escalationLevel, 2)
          assert.strictEqual(afterSecond.get("receivable_overdue")!.escalationDueAt, null)

          assert.deepStrictEqual(
            (yield* told(supervisor)).map((item) => item.kind),
            ["escalated", "escalated"],
          )

          // ---- Bulk assignment is one command: all or nothing, and only to a flow owner.
          const assignees = yield* situations.listAssignees(scope)
          assert.isNotEmpty(assignees)
          assert.notInclude(assignees, watcher.userAccountId)
          assert.strictEqual(
            (yield* Effect.flip(situations.listAssignees({ principal: watcher, tenantId })))._tag,
            "AuthorizationDenied",
          )
          assert.strictEqual(
            (yield* Effect.flip(
              situations.assign({
                ...scope,
                situationIds: [mismatch.id],
                ownerId: watcher.userAccountId,
              }),
            ))._tag,
            "OwnerNotEligible",
          )

          const unknown = yield* Effect.flip(
            situations.assign({
              ...scope,
              situationIds: [mismatch.id, uuidv7()],
              ownerId: owner.userAccountId,
            }),
          )

          assert.strictEqual(unknown._tag, "SituationNotFound")
          assert.strictEqual((yield* open()).get("bill_mismatch")!.ownerId, null)

          const assigned = yield* situations.assign({
            ...scope,
            situationIds: [mismatch.id, approval.id],
            ownerId: owner.userAccountId,
          })

          assert.deepStrictEqual(assigned.map((row) => [row.ownerId, row.escalationDueAt]).flat(), [
            owner.userAccountId,
            null,
            owner.userAccountId,
            null,
          ])

          // Someone else's situation is not taken over silently, and the free one beside it stays free.
          const takenOver = yield* Effect.flip(
            situations.assign({
              ...scope,
              situationIds: [receivable.id, mismatch.id],
              ownerId: ops.userAccountId,
            }),
          )

          assert.strictEqual(takenOver._tag, "SituationAlreadyOwned")
          assert.strictEqual((yield* open()).get("bill_mismatch")!.ownerId, owner.userAccountId)
          assert.strictEqual((yield* open()).get("receivable_overdue")!.ownerId, null)

          // Of two people who take it at the same time, one gets it and the other is told.
          const race = yield* Effect.all(
            [owner, ops].map((who) =>
              Effect.result(
                situations.assign({
                  ...scope,
                  situationIds: [receivable.id],
                  ownerId: who.userAccountId,
                }),
              ),
            ),
            { concurrency: "unbounded" },
          )

          const winner = race.findIndex(Result.isSuccess)

          assert.deepStrictEqual(
            race.filter(Result.isFailure).map((lost) => lost.failure._tag),
            ["SituationAlreadyOwned"],
          )
          assert.strictEqual(
            (yield* open()).get("receivable_overdue")!.ownerId,
            [owner, ops][winner]!.userAccountId,
          )

          // Handing it over has to be asked for.
          const handedOver = yield* situations.assign({
            ...scope,
            situationIds: [receivable.id],
            ownerId: [owner, ops][1 - winner]!.userAccountId,
            reassign: true,
          })

          assert.strictEqual(handedOver[0]!.ownerId, [owner, ops][1 - winner]!.userAccountId)

          // Repeating it changes nothing, and a taken situation no longer escalates.
          const repeated = yield* situations.assign({
            ...scope,
            situationIds: [mismatch.id, approval.id],
            ownerId: owner.userAccountId,
          })

          assert.deepStrictEqual(
            repeated.map((row) => row.id),
            assigned.map((row) => row.id),
          )
          assert.strictEqual((yield* advance("2027-01-20T10:00:00.000")).escalated, 0)

          // ---- Paying the invoice resolves its situation, and the follower hears of it once.
          yield* billing.applySettlement({
            ...scope,
            invoiceId: invoice.id,
            amount: invoice.openAmount,
            source: { type: "settlement.payment", id: uuidv7() },
            settledOn: "2026-12-12",
          })

          const resolution = yield* detect("2026-12-18T09:00:00.000")

          assert.deepStrictEqual(
            resolution.outcomes.map((outcome) => [outcome.type, outcome.resolved]),
            [
              ["receivable_overdue", 1],
              ["bill_mismatch", 0],
              ["approval_waiting", 0],
              ["application_report", 0],
              ["payment_promise_broken", 0],
              ["recall_quiet", 0],
              ["lot_date_near", 0],
              ["arrival_late", 0],
              ["delivery_difference", 0],
              ["return_waiting", 0],
              ["delivery_late", 0],
              ["payee_account_unconfirmed", 0],
              ["ticket_response_deadline", 0],
              ["ticket_resolution_deadline", 0],
              ["allowance_used", 0],
            ],
          )

          assert.isUndefined((yield* open()).get("receivable_overdue"))

          const history = yield* situations.list({
            ...scope,
            type: "receivable_overdue",
            status: "resolved",
          })

          assert.strictEqual(history.length, 1)
          assert.isNotNull(history[0]!.resolvedAt)

          assert.deepStrictEqual((yield* told(watcher)).map((item) => item.kind).toSorted(), [
            "escalated",
            "escalated",
            "opened",
            "resolved",
          ])

          // Detecting again repeats nothing.
          yield* detect("2026-12-18T09:00:00.000")
          assert.strictEqual((yield* told(watcher)).length, 4)

          // ---- Reading the inbox marks nothing; marking read does, once.
          const unread = yield* situations.listInbox({
            principal: watcher,
            tenantId,
            unreadOnly: true,
          })

          assert.strictEqual(unread.length, 4)

          assert.strictEqual(
            yield* situations.markRead({
              principal: watcher,
              tenantId,
              itemIds: unread.map((item) => item.id),
            }),
            4,
          )

          assert.strictEqual(
            yield* situations.markRead({
              principal: watcher,
              tenantId,
              itemIds: unread.map((item) => item.id),
            }),
            0,
          )

          // Someone else's notification is not theirs to mark.
          assert.strictEqual(
            yield* situations.markRead({
              principal: owner,
              tenantId,
              itemIds: unread.map((item) => item.id),
            }),
            0,
          )

          // ---- Following is read only and can be dropped; a stranger cannot drop it.
          assert.strictEqual(
            (yield* Effect.flip(
              situations.unfollow({ principal: owner, tenantId, followId: followed.id }),
            ))._tag,
            "FollowNotFound",
          )

          yield* situations.unfollow({ principal: watcher, tenantId, followId: followed.id })
          yield* situations.unfollow({ principal: watcher, tenantId, followId: flow.id })
          assert.deepStrictEqual(
            yield* situations.listFollows({ principal: watcher, tenantId }),
            [],
          )

          // ---- A reader without the detect capability cannot run a detection.
          assert.instanceOf(
            yield* Effect.flip(situations.detect({ principal: watcher, tenantId, legalEntityId })),
            Error,
          )

          // ---- Only one open situation per subject, whoever tries to add another.
          const duplicate = yield* Effect.tryPromise({
            try: () => client`
              insert into situations.situations
                (tenant_id, legal_entity_id, type, flow, subject_type, subject_id, severity)
              values (${tenantId}, ${legalEntityId}, 'bill_mismatch', 'procure_to_pay', 'billing.supplier_bill',
                      ${bill.id}, 'low')
            `,
            catch: (cause) => cause,
          }).pipe(Effect.flip)

          assert.strictEqual(postgresConstraint(duplicate), "situations_open_subject_key")

          // ---- ADR-0174: a request nobody can decide opens at once and goes to the policy's owners.
          const stuck = yield* approvals.submit({
            principal: person("sit-requester"),
            tenantId,
            subjectType: "test.waiting",
            subjectId: uuidv7(),
            legalEntityId: null,
            amount: "300.00",
            currency: null,
            reason: "order",
          })

          yield* Effect.promise(
            () => client`
              update approvals.approval_request_steps set resolver = 'direct_manager'
              where request_id = ${stuck.id}
            `,
          )
          // The request is younger than the threshold on this day.
          yield* detect("2020-01-06T09:00:00.000")

          const unresolved = (yield* told(ops)).find((item) => item.subjectId === stuck.id)
          assert.deepStrictEqual([unresolved?.kind, unresolved?.severity], ["opened", "high"])
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 300_000 },
)
