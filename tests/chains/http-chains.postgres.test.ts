import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as FileSystem from "effect/FileSystem"
import { InspectionReleaseSubject } from "../../extensions/quality/mod.ts"
import { Etag, HttpPlatform } from "effect/http"
import * as HttpApiClient from "effect/http-api/HttpApiClient"
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"

import { uuidv7 } from "../../framework/foundation/mod.ts"
import { ApprovalCapabilities } from "../../framework/modules/approvals/mod.ts"
import { AuthService } from "../../framework/modules/auth/mod.ts"
import {
  AuthorizationCapabilities,
  AuthorizationService,
} from "../../framework/modules/authorization/mod.ts"
import {
  ApiConflict,
  ApiForbidden,
  ApiNotFound,
  BearerAuth,
} from "../../framework/modules/http/mod.ts"
import { ListConditionsParameter } from "../../framework/modules/list-filters/mod.ts"
import { IdentityCapabilities, UserAccountService } from "../../framework/modules/identity/mod.ts"
import { runAllMigrations } from "../../erp/runtime/migrator/extensions.ts"
import { AccountingCapabilities } from "../../erp/modules/accounting/mod.ts"
import { expireQuotationsOnce } from "../../erp/runtime/worker/quotation-expiry.ts"
import {
  BillingCapabilities,
  BillVarianceSubject,
  MissingGoodsSubject,
} from "../../erp/modules/billing/mod.ts"
import { InventoryCapabilities } from "../../erp/modules/inventory/mod.ts"
import { PartyCapabilities } from "../../erp/modules/party/mod.ts"
import {
  ProcurementCapabilities,
  PurchaseApprovalSubject,
} from "../../erp/modules/procurement/mod.ts"
import { ProductCapabilities } from "../../erp/modules/product/mod.ts"
import {
  OrderApprovalSubject,
  QuotationApprovalSubject,
  ReturnApprovalSubject,
  SalesCapabilities,
} from "../../erp/modules/sales/mod.ts"
import { PaymentApprovalSubject, SettlementCapabilities } from "../../erp/modules/settlement/mod.ts"
import { TaxCapabilities } from "../../erp/modules/tax/mod.ts"
import { AuthSession, TumaataApi } from "../../erp/runtime/api/api.ts"
import { makeApiRoutes, serviceLayers } from "../../erp/runtime/api/mod.ts"
import type { TumaataRuntimeConfiguration } from "../../erp/runtime/config.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

const configuration: TumaataRuntimeConfiguration = {
  deploymentProfile: "entry",
  authentication: { profile: "transitional-local" },
}

const HttpServices = Layer.mergeAll(Path.layer, Etag.layerWeak, HttpPlatform.layer).pipe(
  Layer.provideMerge(FileSystem.layerNoop({})),
)

/** Granted only after each setup route has refused the caller without it. */
const setupCapabilities = [
  SalesCapabilities.customerCreate,
  SalesCapabilities.priceListConfigure,
  SalesCapabilities.quotationDecide,
  SettlementCapabilities.paymentTermConfigure,
  ApprovalCapabilities.policyConfigure,
  ApprovalCapabilities.policyRead,
] as const

const capabilities = [
  ...Object.values(AccountingCapabilities),
  ...Object.values(BillingCapabilities),
  ...Object.values(InventoryCapabilities),
  ...Object.values(PartyCapabilities),
  ...Object.values(ProcurementCapabilities),
  ...Object.values(ProductCapabilities),
  ...Object.values(SalesCapabilities),
  ...Object.values(SettlementCapabilities),
  ...Object.values(TaxCapabilities),
].filter((capability) => !setupCapabilities.some((withheld) => withheld === capability))

// [SAL-CUST-2] [SAL-PRICE-1] [SAL-QUOT-1] [SAL-QUOT-2] [SAL-TERM-1] [SET-TERM-1]
it.live.skipIf(databaseUrl === undefined)(
  "buys, stocks, sells and collects through the API with no step outside it",
  () =>
    withTemporaryDatabase(databaseUrl!, (database) =>
      Effect.gen(function* () {
        yield* runAllMigrations(database)
        const { tenantId, legalEntityId } = yield* seedErpFixture(database)

        const account = yield* Effect.gen(function* () {
          const users = yield* UserAccountService
          const authorization = yield* AuthorizationService
          const auth = yield* AuthService
          const user = yield* users.create({ email: `chain-${uuidv7()}@example.test` })
          yield* authorization.addMember({ userAccountId: user.id, tenantId })

          for (const capability of capabilities) {
            yield* authorization.grant({ userAccountId: user.id, tenantId, capability })
          }

          const { token } = yield* auth.issueSession({ userAccountId: user.id, ttlSeconds: 600 })
          const colleague = yield* users.create({ email: `colleague-${uuidv7()}@example.test` })
          yield* authorization.addMember({ userAccountId: colleague.id, tenantId })

          for (const capability of [
            AuthorizationCapabilities.roleRead,
            AuthorizationCapabilities.roleConfigure,
            AuthorizationCapabilities.roleAssign,
            IdentityCapabilities.directoryRead,
            IdentityCapabilities.membershipManagerSet,
            AuthorizationCapabilities.teamCreate,
            AuthorizationCapabilities.teamMembershipAdd,
            AuthorizationCapabilities.teamMembershipRemove,
          ]) {
            yield* authorization.grant({ userAccountId: user.id, tenantId, capability })
          }

          const colleagueSession = yield* auth.issueSession({
            userAccountId: colleague.id,
            ttlSeconds: 600,
          })

          return {
            token,
            principal: { userAccountId: user.id, sessionId: "scheduled-work" },
            colleague: { id: colleague.id, token: colleagueSession.token },
            allowSetup: Effect.forEach(setupCapabilities, (capability) =>
              authorization.grant({ userAccountId: user.id, tenantId, capability }),
            ),
          }
        }).pipe(Effect.provide(serviceLayers(database, configuration)))

        const { handler } = yield* Effect.acquireRelease(
          Effect.sync(() =>
            HttpRouter.toWebHandler(
              makeApiRoutes(database, configuration).pipe(Layer.provide(HttpServices)),
              { disableLogger: true },
            ),
          ),
          ({ dispose }) => Effect.promise(dispose),
        )

        const bearerClient = HttpApiMiddleware.layerClient(BearerAuth, ({ request, next }) =>
          next(HttpClientRequest.bearerToken(request, account.token)),
        )

        const api = yield* HttpApiClient.make(TumaataApi, { baseUrl: "http://localhost" }).pipe(
          Effect.provide(Layer.merge(FetchHttpClient.layer, bearerClient)),
          Effect.provideService(FetchHttpClient.Fetch, (input, init) =>
            handler(new Request(input, init)),
          ),
        )

        const headers = { "x-tenant-id": tenantId }
        const date = "2026-10-05"

        // Setup: chart, warehouse, stockable product, a supplier and a customer.
        yield* api.Accounting.applyChartTemplate({
          headers,
          payload: { template: "neutral_trading", legalEntityId },
        })

        const warehouse = yield* api.Inventory.createWarehouse({
          headers,
          payload: { legalEntityId, name: "Main" },
        })

        const product = yield* api.Product.createProduct({
          headers,
          payload: { code: "WIDGET", name: "Widget", type: "stockable" },
        })

        yield* api.Inventory.registerProductItem({ headers, payload: { productId: product.id } })

        const trader = Effect.fn("Test.trader")(function* (
          name: string,
          kind: "supplier" | "customer",
        ) {
          const party = yield* api.Parties.create({
            headers,
            payload: { kind: "organization", name },
          })

          yield* api.Parties.assignRole({
            headers,
            params: { id: party.id },
            payload: { role: kind },
          })

          const relationship = yield* api.Parties.createRelationship({
            headers,
            params: { id: party.id },
            payload: { legalEntityId, kind },
          })

          return { partyId: party.id, relationshipId: relationship.id }
        })

        const vendor = yield* trader("PT Pemasok", "supplier")
        const buyer = yield* trader("PT Pembeli", "customer")

        const createCustomer = (partyRelationshipId: string) =>
          api.Sales.createPartyCustomer({
            headers,
            payload: { partyRelationshipId, email: "Finance@Pembeli.test" },
          })

        const createPriceList = api.Sales.createPriceList({
          headers,
          payload: { name: "Retail", currency: "IDR" },
        })

        const setPrice = (priceListId: string, start: { effectiveFrom?: string } = {}) =>
          api.Sales.setPrice({
            headers,
            params: { id: priceListId, productId: product.id },
            payload: { unitPrice: "10.00", ...start },
          })

        const assignPriceList = (customerId: string, priceListId: string) =>
          api.Sales.assignCustomerPriceList({
            headers,
            params: { id: customerId },
            payload: { priceListId },
          })

        const createTerm = api.Settlement.createPaymentTerm({
          headers,
          payload: { code: "net30", name: "Net 30", netDays: 30 },
        })

        const changeTerm = (id: string) =>
          api.Settlement.changePaymentTerm({
            headers,
            params: { id },
            payload: { reason: "Agreed with finance", name: "Net 30 days", netDays: 30 },
          })

        const assignTerm = (partyId: string, paymentTermId: string) =>
          api.Settlement.assignPartyTerm({
            headers,
            params: { id: partyId, side: "receivable" },
            payload: { reason: "Agreed with finance", paymentTermId },
          })

        const configurePolicyOf = (subjectType: string) =>
          api.Approvals.configureApprovalPolicy({
            headers,
            params: { subjectType },
            payload: {
              reason: "Agreed with finance",
              steps: [
                {
                  above: "600.00",
                  approverCapability: ProcurementCapabilities.purchaseOrderApprove,
                },
              ],
            },
          })

        const configurePolicy = configurePolicyOf(PurchaseApprovalSubject)
        const listPolicies = api.Approvals.listApprovalPolicies({ headers })
        const expireQuotations = api.Sales.expireQuotations({ headers })
        const unknownId = uuidv7()

        for (const denied of [
          createCustomer(buyer.relationshipId),
          createPriceList,
          setPrice(unknownId),
          assignPriceList(unknownId, unknownId),
          createTerm,
          changeTerm(unknownId),
          assignTerm(buyer.partyId, unknownId),
          configurePolicy,
          listPolicies,
          expireQuotations,
        ]) {
          assert.instanceOf(yield* Effect.flip(denied), ApiForbidden)
        }

        yield* account.allowSetup

        // ADR-0170: a colleague may do something once a role is given to them, and not after.
        const role = yield* api.Roles.createRole({
          headers,
          payload: { name: "Buyer", capabilities: [ProcurementCapabilities.purchaseOrderRead] },
        })

        const giveRole = (userAccountId: string) =>
          api.Roles.grantRole({
            headers,
            params: { id: role.id },
            payload: { userAccountId, reason: "Position" },
          })

        const colleagueMay = Effect.promise(async () => {
          const response = await handler(
            new Request("http://tumaata.test/auth/session", {
              headers: {
                authorization: `Bearer ${account.colleague.token}`,
                "x-tenant-id": tenantId,
              },
            }),
          )

          return await response.text()
        })

        assert.notInclude(yield* colleagueMay, ProcurementCapabilities.purchaseOrderRead)
        const given = yield* giveRole(account.colleague.id)
        assert.include(yield* colleagueMay, ProcurementCapabilities.purchaseOrderRead)
        const toOneself = yield* Effect.flip(giveRole(account.principal.userAccountId))
        assert.instanceOf(toOneself, ApiConflict)
        assert.strictEqual(toOneself.code, "SelfGrantForbidden")
        yield* api.Roles.revokeRoleGrant({ headers, params: { id: given.id } })
        assert.notInclude(yield* colleagueMay, ProcurementCapabilities.purchaseOrderRead)

        // ADR-0171: the same role through a team the colleague joins.
        const team = yield* api.Teams.createTeam({
          headers,
          payload: { name: "Buyers", owner: account.principal.userAccountId },
        })

        yield* api.Roles.grantRole({
          headers,
          params: { id: role.id },
          payload: { teamId: team.id, reason: "Shift" },
        })
        yield* api.Teams.addTeamMember({
          headers,
          params: { id: team.id },
          payload: { userAccountId: account.colleague.id },
        })
        assert.include(yield* colleagueMay, ProcurementCapabilities.purchaseOrderRead)
        yield* api.Teams.removeTeamMember({
          headers,
          params: { id: team.id, userAccountId: account.colleague.id },
        })
        assert.notInclude(yield* colleagueMay, ProcurementCapabilities.purchaseOrderRead)

        // ADR-0187: limited to one legal entity, a right is never listed as tenant-wide.
        const ledgerRead = "accounting.ledger.read"

        const reader = yield* api.Roles.createRole({
          headers,
          payload: { name: "Ledger reader", capabilities: [ledgerRead] },
        })

        const limited = yield* api.Roles.grantRole({
          headers,
          params: { id: reader.id },
          payload: { userAccountId: account.colleague.id, legalEntityId, reason: "Position" },
        })

        assert.deepStrictEqual(
          [limited.scope, limited.legalEntityId],
          ["legal_entity", legalEntityId],
        )

        const session = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(AuthSession))(
          yield* colleagueMay,
        )

        assert.notInclude(session.capabilities, ledgerRead)
        assert.deepStrictEqual(session.legalEntityCapabilities, [
          { legalEntityId, capabilities: [ledgerRead] },
        ])

        const policyOwner = yield* api.Roles.createRole({
          headers,
          payload: {
            name: "Policy owner",
            capabilities: [ApprovalCapabilities.policyConfigure],
          },
        })

        const cannot = yield* Effect.flip(
          api.Roles.grantRole({
            headers,
            params: { id: policyOwner.id },
            payload: { userAccountId: account.colleague.id, legalEntityId, reason: "Position" },
          }),
        )

        assert.instanceOf(cannot, ApiConflict)
        assert.strictEqual(cannot.code, "RoleCannotBeLimited")
        assert.deepStrictEqual(cannot.capabilities, [ApprovalCapabilities.policyConfigure])

        const policy = yield* configurePolicy
        assert.strictEqual(policy.steps[0]?.above, "600.00")

        const unknownSubject = yield* Effect.flip(configurePolicyOf("procurement.purchase_ordr"))
        assert.instanceOf(unknownSubject, ApiConflict)
        assert.strictEqual(unknownSubject.code, "ApprovalPolicyInvalid")

        // ADR-0174: a step by manager waits as a draft, so the policy in use stays.
        const byManager = yield* api.Approvals.configureApprovalPolicy({
          headers,
          params: { subjectType: PurchaseApprovalSubject },
          payload: {
            reason: "Agreed with finance",
            steps: [
              {
                above: "600.00",
                approverCapability: ProcurementCapabilities.purchaseOrderApprove,
                resolver: "direct_manager",
              },
            ],
          },
        })

        assert.deepStrictEqual(byManager.steps, policy.steps)
        assert.deepStrictEqual(yield* api.Approvals.listApprovalResolvers({ headers }), [
          "direct_manager",
        ])
        const inDraft = { headers, params: { id: byManager.draft!.id } }
        const early = yield* Effect.flip(api.Approvals.activateApprovalPolicy(inDraft))
        assert.instanceOf(early, ApiConflict)
        assert.strictEqual(early.code, "ApprovalSimulationRequired")
        assert.strictEqual((yield* api.Approvals.simulateApprovalPolicy(inDraft)).requests, 0)

        const manager = yield* api.MembershipManagers.setManager({
          headers,
          params: { userAccountId: account.colleague.id },
          payload: { managerId: account.principal.userAccountId },
        })

        assert.deepStrictEqual(yield* api.MembershipManagers.listManagers({ headers }), [manager!])
        // Configuring without a resolver replaces the draft and is used at once.
        assert.deepStrictEqual(yield* configurePolicy, policy)

        // Every type that asks for approval is listed, also one without a policy.
        assert.deepStrictEqual(yield* listPolicies, [
          {
            tenantId,
            ...MissingGoodsSubject,
            steps: [],
            draft: null,
            entityPolicies: [],
            exceptionTeamId: null,
          },
          {
            tenantId,
            subjectType: BillVarianceSubject,
            steps: [],
            draft: null,
            entityPolicies: [],
            measures: [],
            exceptionTeamId: null,
          },
          policy,
          {
            tenantId,
            ...InspectionReleaseSubject,
            steps: [],
            draft: null,
            entityPolicies: [],
            exceptionTeamId: null,
          },
          {
            tenantId,
            ...ReturnApprovalSubject,
            steps: [],
            draft: null,
            entityPolicies: [],
            exceptionTeamId: null,
          },
          {
            tenantId,
            ...OrderApprovalSubject,
            steps: [],
            draft: null,
            entityPolicies: [],
            exceptionTeamId: null,
          },
          {
            tenantId,
            ...QuotationApprovalSubject,
            steps: [],
            draft: null,
            entityPolicies: [],
            exceptionTeamId: null,
          },
          {
            tenantId,
            ...PaymentApprovalSubject,
            steps: [],
            draft: null,
            entityPolicies: [],
            exceptionTeamId: null,
          },
        ])

        // Procure-to-Pay: order, receipt, bill, payment.
        const supplier = yield* api.Procurement.createSupplierAccount({
          headers,
          payload: { supplierRelationshipId: vendor.relationshipId },
        })

        const draft = yield* api.Procurement.draftPurchaseOrder({
          headers,
          payload: {
            supplierAccountId: supplier.id,
            currency: "IDR",
            lines: [{ productId: product.id, quantity: "100", unitPrice: "6.00" }],
          },
        })

        const purchase = { headers, params: { id: draft.purchaseOrderId } }

        const released = yield* api.Procurement.releasePurchaseOrder({
          ...purchase,
          payload: { idempotencyKey: "release" },
        })

        const { purchaseOrderLineId } = released.lines[0]!

        yield* api.Procurement.receiveValued({
          ...purchase,
          payload: {
            warehouseId: warehouse.id,
            receiptDate: date,
            lines: [{ purchaseOrderLineId, quantity: "100" }],
          },
        })

        const bill = yield* api.Billing.billPurchaseOrder({
          headers,
          payload: {
            purchaseOrderId: draft.purchaseOrderId,
            billDate: date,
            supplierReference: "SUP-1",
            lines: [{ purchaseOrderLineId, quantity: "100", unitPrice: "6.00" }],
          },
        })

        assert.strictEqual(bill.total, "600.00")

        // The bill list takes its conditions from the address, and a refused one says what is allowed (ADR-0288).
        const bills = (filter: (typeof ListConditionsParameter)["Type"]) =>
          api.Billing.listSupplierBills({ headers, query: { legalEntityId, filter } })

        const found = yield* bills([
          { field: "line.quantity", operator: "above", value: "99" },
          { field: "total", operator: "between", from: "600", to: "600", currency: "IDR" },
        ])

        assert.deepStrictEqual(
          found.documents.map(({ id, matched }) => [id, matched?.quantity]),
          [[bill.id, "100"]],
        )
        assert.deepInclude(yield* Effect.flip(bills([{ field: "total", operator: "empty" }])), {
          code: "ListConditionRefused",
          problems: ["above", "below", "between"].map((detail) => ({
            kind: "operator",
            node: "total",
            detail,
          })),
        })
        assert.strictEqual(
          (yield* api.Billing.countSupplierBills({ headers, query: { legalEntityId } })).count,
          1,
        )

        yield* api.Billing.defineSupplierBillCustomField({
          headers,
          payload: { key: "project", label: "Proyek", kind: "choice", choices: ["cikarang"] },
        })
        yield* api.Billing.setSupplierBillCustomFields({
          headers,
          params: { id: bill.id },
          payload: { values: { project: "cikarang" } },
        })
        assert.deepStrictEqual(
          yield* api.Billing.countSupplierBillValues({
            headers,
            query: { legalEntityId, field: "custom.project", values: ["cikarang"] },
          }),
          [{ value: "cikarang", count: 1, more: false }],
        )

        // A view keeps the question under a name, with an id that the caller chose.
        const list = "billing.supplier_bill"
        const view = { headers, params: { list, id: uuidv7() } }

        const saved = yield* api.ListViews.saveListView({
          ...view,
          payload: {
            legalEntityId,
            audience: "company",
            name: "Proyek Cikarang",
            conditions: [{ field: "custom.project", operator: "one_of", values: ["cikarang"] }],
          },
        })

        yield* api.ListViews.pinListViews({
          headers,
          params: { list },
          payload: { viewIds: [saved.id] },
        })

        const above = yield* api.ListViews.listViews({
          headers,
          params: { list },
          query: { legalEntityId },
        })

        assert.deepStrictEqual(above.pinned, [view.params.id])
        assert.deepStrictEqual(above.views.at(-1), saved)
        assert.lengthOf((yield* bills(saved.conditions)).documents, 1)

        // What this person chose to see goes back with the views.
        const chosen = { headers, params: { list }, payload: { columns: ["number", "total"] } }
        yield* api.ListViews.chooseListColumns(chosen)
        assert.deepStrictEqual(
          (yield* api.ListViews.listViews({
            headers,
            params: { list },
            query: { legalEntityId },
          })).columns,
          chosen.payload.columns,
        )
        assert.deepInclude(
          yield* Effect.flip(
            api.ListViews.chooseListColumns({ ...chosen, params: { list: "billing.nothing" } }),
          ),
          { code: "ListNotFound" },
        )

        // The supplier list says what is owed, and one search finds the supplier and the bill.
        const [owed] = (yield* api.Parties.listSuppliers({ headers, query: { legalEntityId } }))
          .documents

        assert.deepInclude(owed!.balance, { open: bill.total })

        const everywhere = yield* api.Documents.searchDocuments({
          headers,
          query: { legalEntityId, text: bill.number },
        })

        const [hit] = everywhere.found.filter((group) => group.list === list)
        assert.deepInclude(hit!.results[0], { id: bill.id, partyName: owed!.name })

        yield* api.ListViews.removeListView(view)
        assert.deepInclude(yield* Effect.flip(api.ListViews.removeListView(view)), {
          code: "ListViewNotFound",
        })

        yield* api.Settlement.makePayment({
          headers,
          payload: {
            legalEntityId,
            partyId: vendor.partyId,
            paymentDate: date,
            amount: bill.total,
            allocations: [{ invoiceId: bill.id, amount: bill.total }],
          },
        })

        // The policy asks for approval above 600.00: the order above was at the limit, this is over.
        const large = yield* api.Procurement.draftPurchaseOrder({
          headers,
          payload: {
            supplierAccountId: supplier.id,
            currency: "IDR",
            lines: [{ productId: product.id, quantity: "101", unitPrice: "6.00" }],
          },
        })

        const unapproved = yield* Effect.flip(
          api.Procurement.releasePurchaseOrder({
            headers,
            params: { id: large.purchaseOrderId },
            payload: { idempotencyKey: "release-large" },
          }),
        )

        assert.instanceOf(unapproved, ApiConflict)

        // The customer role is refused for a supplier relationship.
        const refused = yield* Effect.flip(createCustomer(vendor.relationshipId))
        assert.instanceOf(refused, ApiConflict)
        assert.strictEqual(refused.code, "CustomerPartyRoleInvalid")

        const customer = yield* createCustomer(buyer.relationshipId)
        assert.strictEqual(customer.name, "PT Pembeli")
        assert.strictEqual(customer.email, "finance@pembeli.test")
        assert.strictEqual(customer.legalEntityId, legalEntityId)
        assert.deepStrictEqual(yield* createCustomer(buyer.relationshipId), customer)

        yield* api.Parties.addAddress({
          headers,
          params: { id: buyer.partyId },
          payload: {
            purpose: "billing",
            primary: true,
            line1: "Jl. Contoh 1",
            city: "Jakarta",
            countryCode: "ID",
          },
        })

        const priceList = yield* createPriceList
        assert.instanceOf(yield* Effect.flip(createPriceList), ApiConflict)
        assert.instanceOf(yield* Effect.flip(setPrice(unknownId)), ApiNotFound)
        assert.strictEqual((yield* setPrice(priceList.id)).unitPrice, "10.00")

        const passedDate = yield* Effect.flip(
          setPrice(priceList.id, { effectiveFrom: "2020-01-01" }),
        )

        assert.instanceOf(passedDate, ApiConflict)
        assert.strictEqual(passedDate.code, "PriceDatePassed")

        const savePrice = (expectedPrice: string) =>
          api.Sales.savePrices({
            headers,
            payload: {
              effectiveFrom: "2099-01-01",
              prices: [
                {
                  priceListId: priceList.id,
                  productId: product.id,
                  unitPrice: "11.00",
                  expectedPrice,
                },
              ],
            },
          })

        const changedPrice = yield* Effect.flip(savePrice("9.00"))
        assert.instanceOf(changedPrice, ApiConflict)
        assert.strictEqual(changedPrice.code, "PriceChanged")
        assert.strictEqual((yield* savePrice("10.00")).saved, 1)

        const prices = yield* api.Sales.listPrices({
          headers,
          params: { id: priceList.id },
          query: { limit: 1 },
        })

        assert.strictEqual(prices.prices[0]?.unitPrice, "10.00")
        assert.deepStrictEqual(prices.prices[0]?.scheduled, [
          { effectiveFrom: "2099-01-01", unitPrice: "11.00" },
        ])

        const cancelled = yield* api.Sales.cancelScheduledPrices({
          headers,
          params: { id: priceList.id },
          payload: { productIds: [product.id] },
        })

        assert.strictEqual(cancelled.cancelled, 1)
        assert.strictEqual((yield* api.Sales.listPriceLists({ headers }))[0]?.priceCount, 1)
        assert.deepStrictEqual(yield* api.Product.listProductCategories({ headers }), [])
        assert.instanceOf(yield* Effect.flip(assignPriceList(customer.id, unknownId)), ApiNotFound)

        // ADR-0176: a customer's field names a product, and the customer list filters by it.
        yield* api.Sales.defineSalesCustomField({
          headers,
          payload: {
            key: "usual",
            label: "Usual product",
            kind: "reference",
            referenceTarget: "product.product",
            many: true,
          },
        })
        yield* api.Sales.setCustomerCustomFields({
          headers,
          params: { id: customer.id },
          payload: { values: { usual: [product.id] } },
        })

        const customersWith = (usual: string) =>
          api.Sales.listCustomers({ headers, query: { fields: { usual } } }).pipe(
            Effect.map((found) => found.map(({ id }) => id)),
          )

        assert.deepStrictEqual(yield* customersWith(product.id), [customer.id])
        assert.deepStrictEqual(yield* customersWith(unknownId), [])

        const candidates = yield* api.Sales.searchCustomerFieldCandidates({
          headers,
          params: { id: customer.id, key: "usual" },
          query: { search: "" },
        })

        assert.include(
          candidates.map(({ id }) => id),
          product.id,
        )

        const referenced = yield* api.Sales.getCustomerFieldReferences({
          headers,
          params: { id: customer.id },
        })

        assert.deepStrictEqual(referenced, {
          usual: [{ id: product.id, label: `${product.code} ${product.name}`, active: true }],
        })
        assert.strictEqual(
          (yield* assignPriceList(customer.id, priceList.id)).priceListId,
          priceList.id,
        )

        const term = yield* createTerm
        assert.strictEqual(term.code, "NET30")
        assert.instanceOf(yield* Effect.flip(createTerm), ApiConflict)

        const missingTerm = yield* Effect.flip(assignTerm(buyer.partyId, unknownId))
        assert.instanceOf(missingTerm, ApiNotFound)
        assert.strictEqual(missingTerm.code, "PaymentTermNotFound")

        const missingParty = yield* Effect.flip(assignTerm(unknownId, term.id))
        assert.instanceOf(missingParty, ApiNotFound)
        assert.strictEqual(missingParty.code, "PaymentTermPartyNotFound")
        yield* assignTerm(buyer.partyId, term.id)
        assert.instanceOf(yield* Effect.flip(changeTerm(unknownId)), ApiNotFound)

        const changedTerm = yield* changeTerm(term.id)
        assert.deepStrictEqual(yield* api.Settlement.listPaymentTerms({ headers }), [
          { ...changedTerm, code: "NET30", receivableParties: 1, payableParties: 0 },
        ])

        // Only the sent quotation whose validity has passed expires.
        const sendLapsedQuotation = Effect.gen(function* () {
          const { id } = yield* api.Sales.draftQuotation({
            headers,
            payload: {
              customerId: customer.id,
              validUntil: "2020-01-31",
              lines: [{ productId: product.id, quantity: "1" }],
            },
          })

          yield* api.Sales.sendQuotation({ headers, params: { id } })

          return id
        })

        const lapsedId = yield* sendLapsedQuotation

        // Before anything marks it expired, it can no longer be accepted.
        const lapsed = yield* Effect.flip(
          api.Sales.acceptQuotation({ headers, params: { id: lapsedId } }),
        )

        assert.instanceOf(lapsed, ApiConflict)
        assert.strictEqual(lapsed.code, "QuotationLapsed")

        // Order-to-Cash: quotation, order, delivery, invoice, receipt.
        const quotation = yield* api.Sales.draftQuotation({
          headers,
          payload: {
            customerId: customer.id,
            validUntil: "2099-12-31",
            lines: [{ productId: product.id, quantity: "10" }],
          },
        })

        const quoted = { headers, params: { id: quotation.id } }
        yield* api.Sales.sendQuotation(quoted)
        assert.deepStrictEqual(yield* expireQuotations, { quotationIds: [lapsedId] })
        assert.deepStrictEqual(yield* expireQuotations, { quotationIds: [] })

        // The scheduled pass does the same without a caller, and needs the same capability.
        const scheduledId = yield* sendLapsedQuotation

        const scheduledPass = (principal: typeof account.principal) =>
          expireQuotationsOnce({ tenantId, principal }).pipe(
            Effect.provide(serviceLayers(database, configuration)),
          )

        const deniedPass = yield* Effect.flip(
          scheduledPass({ ...account.principal, userAccountId: uuidv7() }),
        )

        assert.strictEqual(deniedPass._tag, "AuthorizationDenied")
        assert.deepStrictEqual(yield* scheduledPass(account.principal), [scheduledId])
        assert.deepStrictEqual(yield* scheduledPass(account.principal), [])
        yield* api.Sales.acceptQuotation(quoted)
        const { orderId } = yield* api.Sales.convertQuotation(quoted)
        const sale = { headers, params: { id: orderId } }

        yield* api.Sales.confirmOrder({
          ...sale,
          payload: { commandId: "confirm", correlationId: "chain", idempotencyKey: "confirm" },
        })

        // Every list of documents has the same four routes (ADR-0288).
        const status = [
          { field: "status", operator: "one_of" as const, values: ["confirmed"] },
          { field: "line.quantity", operator: "above" as const, value: "0" },
        ]

        const listQuery = { legalEntityId, filter: status }

        const sold = yield* api.Sales.listSalesOrders({
          headers,
          query: { ...listQuery, limit: 1 },
        })

        assert.deepInclude(sold.documents[0], { id: orderId, status: "confirmed" })
        assert.deepStrictEqual(yield* api.Sales.countSalesOrders({ headers, query: listQuery }), {
          count: 1,
          more: false,
        })
        assert.deepInclude(
          (yield* api.Sales.describeSalesOrderFilters({ headers, query: { legalEntityId } })).at(0),
          { key: "customer", referenceTarget: "sales.customer" },
        )
        assert.deepStrictEqual(
          yield* api.Sales.countSalesOrderValues({
            headers,
            query: { legalEntityId, field: "status", values: ["confirmed", "draft"] },
          }),
          [
            { value: "confirmed", count: 1, more: false },
            { value: "draft", count: 0, more: false },
          ],
        )

        const fulfillment = yield* api.Sales.getOrderFulfillment(sale)

        yield* api.Process.deliverOrder({
          headers,
          payload: {
            orderId,
            warehouseId: warehouse.id,
            deliveryDate: date,
            lines: [{ orderLineId: fulfillment.lines[0]!.orderLineId, quantity: "10" }],
          },
        })

        const invoice = yield* api.Billing.invoiceSalesOrder({
          headers,
          payload: { orderId, invoiceDate: date },
        })

        assert.strictEqual(invoice.total, "100.00")

        const printed = yield* api.Billing.getPrintedBillingDocument({
          headers,
          params: { id: invoice.id },
          query: {},
        })

        assert.strictEqual(printed.issuance?.dueDate, "2026-11-04")
        assert.strictEqual(printed.issuance?.paymentTerms, "Net 30 days")
        yield* api.Settlement.receivePayment({
          headers,
          payload: {
            legalEntityId,
            partyId: buyer.partyId,
            paymentDate: date,
            amount: invoice.total,
            allocations: [{ invoiceId: invoice.id, amount: invoice.total }],
          },
        })

        // Nothing is left open, and the stock left is worth what was paid for it.
        for (const side of ["payable", "receivable"] as const) {
          const aging = yield* api.Settlement.agingReport({
            headers,
            query: { legalEntityId, side, asOf: date },
          })

          assert.strictEqual(aging.totals.total, "0.00")
        }

        const valuation = yield* api.Inventory.stockValuation({
          headers,
          params: { id: legalEntityId },
        })

        assert.strictEqual(valuation.totalValue, "540.00")

        // Stock of the previous system is loaded over HTTP too, once per item and warehouse.
        const gadget = yield* api.Product.createProduct({
          headers,
          payload: { code: "GADGET", name: "Gadget", type: "stockable" },
        })

        const opened = yield* api.Inventory.registerProductItem({
          headers,
          payload: { productId: gadget.id },
        })

        const loadStock = (openingId: string, quantity: string) =>
          api.Inventory.loadOpeningStock({
            headers,
            params: { id: warehouse.id },
            payload: {
              openingId,
              cutoffDate: date,
              lines: [
                {
                  itemId: opened.id,
                  quantity,
                  sourceValue: "60.00",
                  tracking: "none",
                  reservedQuantity: "0",
                  inTransitQuantity: "0",
                },
              ],
            },
          })

        const openingId = uuidv7()
        const load = yield* loadStock(openingId, "4")
        assert.deepStrictEqual([load.value, load.valueToClear], ["60.00", "60.00"])
        assert.deepStrictEqual(yield* loadStock(openingId, "4"), load)

        const refusals = yield* Effect.all([
          Effect.flip(loadStock(openingId, "5")),
          Effect.flip(loadStock(uuidv7(), "4")),
        ])

        assert.deepStrictEqual(
          refusals.map((refusal) => refusal instanceof ApiConflict),
          [true, true],
        )
      }).pipe(Effect.scoped),
    ),
)
