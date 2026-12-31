import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import { Etag, HttpPlatform } from "effect/http"
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware"
import * as HttpApiTest from "effect/http-api/HttpApiTest"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"

import { unusedService } from "../../../tests/support/unused-service.ts"
import { noDocumentLists } from "../../../tests/support/no-document-lists.ts"
import { partial } from "../../../tests/support/partial.ts"
import { BillingHttpHandlers } from "../../modules/billing/http.ts"
import {
  PrintLayoutOptionNotReleased,
  PrintLayoutRefused,
} from "../../../framework/modules/print-layouts/mod.ts"
import {
  BillingDocumentNotFound,
  BillFields,
  BillingInvoiceLayout,
  BillListService,
  BillViews,
  BillingOpeningService,
  type BillingOpeningServiceContract,
  BillingService,
  type BillingDocumentType,
  type BillingServiceContract,
} from "../../modules/billing/mod.ts"
import { SettlementHttpHandlers } from "../../modules/settlement/http.ts"
import {
  BankMatchExceedsAvailable,
  BankLineRepeatConflict,
  BankMatchNotFound,
  CashCloseService,
  type CashCloseService as CashCloseServiceContract,
  BankStatementNotFound,
  InvalidBankStatement,
  OrderAdvancesService,
  type OrderAdvancesServiceContract,
  PayeeAccountCheckService,
  type PayeeAccountCheckServiceContract,
  SettlementService,
  type PaymentType,
  type SettlementServiceContract,
} from "../../modules/settlement/mod.ts"
import { BearerAuth, CurrentPrincipal, TumaataApi } from "./api.ts"

const noPayeeAccountCheck = Layer.succeed(
  PayeeAccountCheckService,
  partial<PayeeAccountCheckServiceContract>()({}),
)

const noOrderAdvances = Layer.succeed(
  OrderAdvancesService,
  partial<OrderAdvancesServiceContract>()({}),
)

const noCashCloses = Layer.succeed(CashCloseService, partial<CashCloseServiceContract>()({}))

const tenantId = "018f3000-0000-7000-8000-000000000001"
const legalEntityId = "018f3000-0000-7000-8000-000000000002"
const partyId = "018f3000-0000-7000-8000-000000000003"
const orderId = "018f3000-0000-7000-8000-000000000004"
const invoiceId = "018f3000-0000-7000-8000-000000000005"
const journalEntryId = "018f3000-0000-7000-8000-000000000006"
const paymentId = "018f3000-0000-7000-8000-000000000007"
const principal = { userAccountId: "billing-api-user", sessionId: "billing-api-session" }

const invoice: BillingDocumentType = {
  id: invoiceId,
  tenantId,
  legalEntityId,
  kind: "customer_invoice",
  partyId,
  number: "INV-0001",
  invoiceDate: "2026-10-24",
  subtotal: "10.00",
  taxTotal: "1.10",
  total: "11.10",
  openAmount: "11.10",
  sourceType: "sales.order",
  sourceId: orderId,
  creditedInvoiceId: null,
  supplierReference: null,
  journalEntryId,
  lines: [],
}

const payment: PaymentType = {
  id: paymentId,
  tenantId,
  legalEntityId,
  direction: "incoming",
  partyId,
  number: "RCT-0001",
  paymentDate: "2026-10-24",
  amount: "11.10",
  unallocatedAmount: "0.00",
  cashAccountId: null,
  journalEntryId,
  allocations: [{ invoiceId, amount: "11.10" }],
  purpose: "settlement",
  refundedAmount: "0.00",
}

const layoutVersion = {
  id: "018f3000-0000-7000-8000-000000000008",
  tenantId,
  legalEntityId,
  documentType: "billing.customer_invoice",
  layoutId: "018f3000-0000-7000-8000-000000000009",
  version: 1,
  settings: {
    headerText: "Thank you for your business",
    footerText: null,
    fields: ["due_date"],
    columns: ["description", "net_amount"],
    paperSize: "A4" as const,
  },
  createdBy: principal.userAccountId,
  createdAt: "2026-12-11T00:00:00.000Z",
}

type InvoiceLayoutContract = typeof BillingInvoiceLayout.Service

const noInvoiceLayout = Layer.succeed(BillingInvoiceLayout, partial<InvoiceLayoutContract>()({}))

const noBillList = Layer.mergeAll(
  Layer.succeed(BillFields, partial<BillFields>()({})),
  Layer.succeed(BillListService, partial<BillListService>()({})),
  Layer.succeed(BillViews, partial<BillViews>()({})),
)

const noOpening = Layer.succeed(
  BillingOpeningService,
  unusedService<BillingOpeningServiceContract>("opening"),
)

const TestHttpServices = Layer.mergeAll(Path.layer, Etag.layerWeak, HttpPlatform.layer).pipe(
  Layer.provideMerge(FileSystem.layerNoop({})),
)

const bearer = Layer.succeed(BearerAuth, {
  bearer: (effect) => Effect.provideService(effect, CurrentPrincipal, principal),
})

const bearerClient = HttpApiMiddleware.layerClient(BearerAuth, ({ request, next }) =>
  next(HttpClientRequest.bearerToken(request, "billing-token")),
)

it.layer(TestHttpServices)("billing and settlement API contracts", (it) => {
  it.effect("forwards tenant and bearer context and maps typed failures", () =>
    Effect.gen(function* () {
      const observed: unknown[] = []

      const billing = partial<BillingServiceContract>()({
        listDocuments: (input: Parameters<BillingServiceContract["listDocuments"]>[0]) =>
          Effect.sync(() => {
            observed.push(input)

            return [invoice]
          }),
        getDocument: (input: Parameters<BillingServiceContract["getDocument"]>[0]) =>
          input.invoiceId === invoiceId
            ? Effect.succeed(invoice)
            : Effect.fail(new BillingDocumentNotFound({ tenantId, invoiceId: input.invoiceId })),
        listOpenItems: () =>
          Effect.succeed([
            {
              invoiceId,
              kind: "customer_invoice" as const,
              number: "INV-0001",
              partyId,
              invoiceDate: "2026-10-24",
              total: "11.10",
              openAmount: "11.10",
            },
          ]),
        invoiceSalesOrder: () => Effect.succeed(invoice),
      })

      const settlement = partial<SettlementServiceContract>()({
        listPayments: () => Effect.succeed([payment]),
        receivePayment: (input: Parameters<SettlementServiceContract["receivePayment"]>[0]) =>
          Effect.sync(() => {
            observed.push(input)

            return payment
          }),
      })

      const handlers = Layer.mergeAll(BillingHttpHandlers, SettlementHttpHandlers).pipe(
        Layer.provide(bearer),
        Layer.provide(noDocumentLists),
        Layer.provide(noOpening),
        Layer.provide(Layer.succeed(BillingService, billing)),
        Layer.provide(Layer.merge(noInvoiceLayout, noBillList)),
        Layer.provide(Layer.succeed(SettlementService, settlement)),
        Layer.provide(noCashCloses),
        Layer.provide(noOrderAdvances),
        Layer.provide(noPayeeAccountCheck),
      )

      const client = yield* HttpApiTest.groups(TumaataApi, ["Billing", "Settlement"]).pipe(
        Effect.provide(Layer.mergeAll(handlers, bearerClient, bearer)),
      )

      const headers = { "x-tenant-id": tenantId }

      assert.deepStrictEqual(
        yield* client.Billing.listBillingDocuments({
          headers,
          query: { legalEntityId, side: "receivable" },
        }),
        [invoice],
      )
      // SAFETY: the test calls this double only with inputs of the shape it reads.
      const listed = observed.at(-1) as { tenantId: string; principal: typeof principal }
      assert.strictEqual(listed.tenantId, tenantId)
      assert.deepStrictEqual(listed.principal, principal)

      assert.deepStrictEqual(
        yield* client.Billing.getBillingDocument({ params: { id: invoiceId }, headers }),
        invoice,
      )

      const missing = yield* Effect.flip(
        client.Billing.getBillingDocument({
          params: { id: "018f3000-0000-7000-8000-0000000000ff" },
          headers,
        }),
      )

      assert.strictEqual(missing._tag, "ApiNotFound")

      assert.strictEqual(
        (yield* client.Billing.listOpenItems({
          headers,
          query: { legalEntityId, side: "receivable", asOf: "2026-10-24" },
        }))[0]?.openAmount,
        "11.10",
      )
      assert.deepStrictEqual(
        yield* client.Billing.invoiceSalesOrder({
          headers,
          payload: { orderId, invoiceDate: "2026-10-24" },
        }),
        invoice,
      )
      assert.deepStrictEqual(
        yield* client.Settlement.receivePayment({
          headers,
          payload: {
            legalEntityId,
            partyId,
            paymentDate: "2026-10-24",
            amount: "11.10",
            allocations: [{ invoiceId, amount: "11.10" }],
          },
        }),
        payment,
      )
      assert.deepStrictEqual(
        yield* client.Settlement.listPayments({ headers, query: { legalEntityId } }),
        [payment],
      )
      // SAFETY: the test calls this double only with inputs of the shape it reads.
      const received = observed.at(-1) as { tenantId: string; amount: string }
      assert.strictEqual(received.tenantId, tenantId)
      assert.strictEqual(received.amount, "11.10")
    }),
  )

  it.effect(
    "serves the invoice print layout and the printed document, and maps layout failures",
    () =>
      Effect.gen(function* () {
        const saved: unknown[] = []

        const billing = partial<BillingServiceContract>()({
          getPrintedDocument: () =>
            Effect.succeed({
              document: invoice,
              layout: layoutVersion,
              issuance: { dueDate: "2026-11-23", paymentTerms: "Net 30", billingAddress: null },
              form: null,
            }),
        })

        const invoiceLayout = partial<InvoiceLayoutContract>()({
          getLayout: () =>
            Effect.succeed({
              released: {
                fields: ["due_date"],
                columns: ["description", "net_amount"],
                rules: ["customer"],
              },
              active: layoutVersion,
              layouts: [],
            }),
          removeLayout: ({ layoutId }: Parameters<InvoiceLayoutContract["removeLayout"]>[0]) =>
            Effect.fail(
              new PrintLayoutRefused({
                tenantId,
                documentType: layoutId,
                reason: "default_fixed",
              }),
            ),
          saveLayout: (input: Parameters<InvoiceLayoutContract["saveLayout"]>[0]) =>
            input.settings.columns.includes("discount")
              ? Effect.fail(
                  new PrintLayoutOptionNotReleased({
                    tenantId,
                    documentType: "billing.customer_invoice",
                    option: "column",
                    name: "discount",
                  }),
                )
              : Effect.sync(() => {
                  saved.push(input)

                  return { ...layoutVersion, version: 2, settings: input.settings }
                }),
        })

        const handlers = BillingHttpHandlers.pipe(
          Layer.provide(bearer),
          Layer.provide(noDocumentLists),
          Layer.provide(Layer.merge(noOpening, noBillList)),
          Layer.provide(Layer.succeed(BillingService, billing)),
          Layer.provide(Layer.succeed(BillingInvoiceLayout, invoiceLayout)),
        )

        const client = yield* HttpApiTest.groups(TumaataApi, ["Billing"]).pipe(
          Effect.provide(Layer.mergeAll(handlers, bearerClient, bearer)),
        )

        const headers = { "x-tenant-id": tenantId }

        const printed = yield* client.Billing.getPrintedBillingDocument({
          params: { id: invoiceId },
          query: {},
          headers,
        })

        assert.strictEqual(printed.layout?.version, 1)
        assert.strictEqual(printed.issuance?.paymentTerms, "Net 30")

        const current = yield* client.Billing.getInvoicePrintLayout({
          headers,
          query: { legalEntityId },
        })

        assert.deepStrictEqual(current.released.columns, ["description", "net_amount"])

        const settings = { ...layoutVersion.settings, paperSize: "Letter" as const }

        const next = yield* client.Billing.saveInvoicePrintLayout({
          headers,
          payload: { legalEntityId, expectedVersion: 1, settings },
        })

        assert.strictEqual(next.version, 2)
        assert.deepStrictEqual(saved, [
          { principal, tenantId, legalEntityId, expectedVersion: 1, settings },
        ])

        const refused = yield* Effect.flip(
          client.Billing.saveInvoicePrintLayout({
            headers,
            payload: {
              legalEntityId,
              expectedVersion: 1,
              settings: { ...settings, columns: ["discount"] },
            },
          }),
        )

        assert.strictEqual(refused._tag, "ApiConflict")

        const kept = yield* Effect.flip(
          client.Billing.removeInvoicePrintLayout({
            headers,
            params: { id: layoutVersion.layoutId },
            query: { legalEntityId },
          }),
        )

        assert.strictEqual(kept._tag, "ApiConflict")
      }),
  )

  it.effect("forwards withholding and bank reconciliation commands and maps their failures", () =>
    Effect.gen(function* () {
      const observed: unknown[] = []
      const lineId = "018f3000-0000-7000-8000-000000000008"
      const matchId = "018f3000-0000-7000-8000-000000000009"
      const bankAccountId = "018f3000-0000-7000-8000-00000000000a"
      const withholdingAccountId = "018f3000-0000-7000-8000-00000000000b"

      const withholding = {
        amount: "0.20",
        certificateReference: "BP-0001",
        accountId: withholdingAccountId,
      }

      const match = { id: matchId, tenantId, lineId, paymentId, amount: "10.90", reversed: false }

      const settlement = partial<SettlementServiceContract>()({
        receivePayment: (input: Parameters<SettlementServiceContract["receivePayment"]>[0]) =>
          Effect.sync(() => {
            observed.push(input)

            return { ...payment, withholding }
          }),
        importBankStatement: (
          input: Parameters<SettlementServiceContract["importBankStatement"]>[0],
        ) =>
          input.content === ""
            ? Effect.fail(new InvalidBankStatement({ row: 1, reason: "no statement lines" }))
            : Effect.succeed({
                id: lineId,
                tenantId,
                legalEntityId,
                bankAccountId,
                sourceName: input.sourceName,
                checksum: "0".repeat(64),
                balances: null,
                lineCount: 1,
                suspectedCount: 0,
              }),
        matchBankLine: (input: Parameters<SettlementServiceContract["matchBankLine"]>[0]) =>
          input.amount === "99.00"
            ? Effect.fail(
                new BankMatchExceedsAvailable({
                  tenantId,
                  lineId,
                  paymentId,
                  available: "10.90",
                  requested: "99.00",
                }),
              )
            : Effect.succeed(match),
        reverseBankMatch: (input: Parameters<SettlementServiceContract["reverseBankMatch"]>[0]) =>
          input.matchId === matchId
            ? Effect.succeed({ ...match, reversed: true })
            : Effect.fail(new BankMatchNotFound({ tenantId, matchId: input.matchId })),
        bankReconciliation: () =>
          Effect.succeed({
            legalEntityId,
            bankAccountId,
            balances: { last: null, gaps: [], withoutBalances: 0 },
            suspectedCount: 2,
            lines: [],
            payments: [],
            matches: [],
          }),
        listBankRepeats: (input: Parameters<SettlementServiceContract["listBankRepeats"]>[0]) =>
          Effect.sync(() => {
            observed.push(input)

            return []
          }),
        decideBankRepeats: (
          input: Parameters<SettlementServiceContract["decideBankRepeats"]>[0],
        ) =>
          input.lineId === undefined
            ? Effect.fail(new BankStatementNotFound({ tenantId, statementId: matchId }))
            : input.decision === "repeated"
              ? Effect.fail(new BankLineRepeatConflict({ tenantId, lineId, reason: "matched" }))
              : Effect.succeed({ lines: [{ lineId, status: input.decision }] }),
      })

      const handlers = SettlementHttpHandlers.pipe(
        Layer.provide(bearer),
        Layer.provide(noDocumentLists),
        Layer.provide(Layer.succeed(SettlementService, settlement)),
        Layer.provide(noCashCloses),
        Layer.provide(noOrderAdvances),
        Layer.provide(noPayeeAccountCheck),
      )

      const client = yield* HttpApiTest.groups(TumaataApi, ["Settlement"]).pipe(
        Effect.provide(Layer.mergeAll(handlers, bearerClient, bearer)),
      )

      const headers = { "x-tenant-id": tenantId }

      const received = yield* client.Settlement.receivePayment({
        headers,
        payload: {
          legalEntityId,
          partyId,
          paymentDate: "2026-10-24",
          amount: "11.10",
          allocations: [{ invoiceId, amount: "11.10" }],
          withholding,
        },
      })

      assert.deepStrictEqual(received.withholding, withholding)
      // SAFETY: the test calls this double only with inputs of the shape it reads.
      assert.deepStrictEqual((observed.at(-1) as { withholding: unknown }).withholding, withholding)

      const statement = yield* client.Settlement.importBankStatement({
        headers,
        payload: { legalEntityId, bankAccountId, sourceName: "oct.csv", content: "x" },
      })

      assert.strictEqual(statement.sourceName, "oct.csv")

      const invalid = yield* Effect.flip(
        client.Settlement.importBankStatement({
          headers,
          payload: { legalEntityId, bankAccountId, sourceName: "oct.csv", content: "" },
        }),
      )

      assert.strictEqual(invalid._tag, "ApiInvalidRequest")

      assert.deepStrictEqual(
        yield* client.Settlement.matchBankLine({
          headers,
          payload: { lineId, paymentId, amount: "10.90" },
        }),
        match,
      )

      const over = yield* Effect.flip(
        client.Settlement.matchBankLine({
          headers,
          payload: { lineId, paymentId, amount: "99.00" },
        }),
      )

      assert.strictEqual(over._tag, "ApiConflict")

      assert.strictEqual(
        (yield* client.Settlement.reverseBankMatch({ params: { id: matchId }, headers })).reversed,
        true,
      )

      const unknown = yield* Effect.flip(
        client.Settlement.reverseBankMatch({
          params: { id: "018f3000-0000-7000-8000-0000000000ff" },
          headers,
        }),
      )

      assert.strictEqual(unknown._tag, "ApiNotFound")

      assert.deepStrictEqual(
        yield* client.Settlement.bankReconciliation({
          headers,
          query: { legalEntityId, bankAccountId, lineOffset: 1, paymentOffset: 1 },
        }),
        {
          legalEntityId,
          bankAccountId,
          balances: { last: null, gaps: [], withoutBalances: 0 },
          suspectedCount: 2,
          lines: [],
          payments: [],
          matches: [],
        },
      )

      yield* client.Settlement.listBankRepeats({
        headers,
        query: { legalEntityId, bankAccountId, status: "repeated", afterLineId: lineId, limit: 5 },
      })

      assert.deepStrictEqual(observed.at(-1), {
        principal,
        tenantId,
        legalEntityId,
        bankAccountId,
        status: "repeated",
        afterLineId: lineId,
        limit: 5,
      })

      const decide = (payload: {
        readonly lineId?: string
        readonly statementId?: string
        readonly decision: "repeated" | "separate"
      }) => client.Settlement.decideBankRepeats({ headers, payload })

      assert.deepStrictEqual(yield* decide({ lineId, decision: "separate" }), {
        lines: [{ lineId, status: "separate" }],
      })
      assert.strictEqual(
        (yield* Effect.flip(decide({ lineId, decision: "repeated" })))._tag,
        "ApiConflict",
      )
      assert.strictEqual(
        (yield* Effect.flip(decide({ statementId: matchId, decision: "repeated" })))._tag,
        "ApiNotFound",
      )
    }),
  )
})
