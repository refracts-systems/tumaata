import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as TestClock from "effect/testing/TestClock"
import type { Sql } from "postgres"

import { AccountingCapabilities, ExchangeRateService } from "../../erp/modules/accounting/mod.ts"
import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import {
  OrderApprovalSubject,
  SalesCapabilities,
  SalesDocumentService,
  SalesService,
} from "../../erp/modules/sales/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { ApprovalCapabilities, ApprovalService } from "../../framework/modules/approvals/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture, seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { migrationSteps } from "../support/migration-steps.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const seller = { userAccountId: "currency-seller", sessionId: "currency-seller-session" }
const director = { userAccountId: "currency-director", sessionId: "currency-director-session" }
const note = { reason: "Agreed with finance" }

/** Without a right on the exchange rates: the limits are compared for a seller who reads no books. */
const sellerCapabilities = [
  ...Object.values(PartyCapabilities),
  ...Object.values(ProductCapabilities),
  ...Object.values(SalesCapabilities),
  ...Object.values(ApprovalCapabilities),
]

const grantsOf = (tenantId: string) => [
  ...sellerCapabilities.map((capability) => ({ ...seller, tenantId, capability })),
  ...[...sellerCapabilities, ...Object.values(AccountingCapabilities)].map((capability) => ({
    ...director,
    tenantId,
    capability,
  })),
]

const million = (amount: number) => `${amount}000000.00`

const [staff, finance, cfo, board] = [
  SalesCapabilities.quotationDecide,
  SalesCapabilities.creditLimitConfigure,
  SalesCapabilities.orderConfirm,
  SalesCapabilities.orderCancel,
]

/** Levels of which exactly one covers an amount (ADR-0302). */
const levels = (...limits: readonly [number, number, number]) => [
  { above: "0.00", upTo: million(limits[0]), approverCapability: staff },
  { above: million(limits[0]), upTo: million(limits[1]), approverCapability: finance },
  { above: million(limits[1]), upTo: million(limits[2]), approverCapability: cfo },
  { above: million(limits[2]), approverCapability: board },
]

const setBaseCurrency = (client: Sql, legalEntityId: string, currency: string) =>
  Effect.promise(
    () => client`
      update accounting.legal_entity_accounting_configurations set base_currency = ${currency}
      where legal_entity_id = ${legalEntityId}
    `,
  )

// ADR-0302 [SAL-ORDER-4] [SAL-CREDIT-1]
it.effect.skipIf(databaseUrl === undefined)(
  "compares an order in another currency with the limits at the rate of the day it is submitted",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        yield* Effect.gen(function* () {
          const party = yield* PartyService
          const products = yield* ProductService
          const documents = yield* SalesDocumentService
          const sales = yield* SalesService
          const approvals = yield* ApprovalService
          const rates = yield* ExchangeRateService
          const scope = { principal: seller, tenantId }
          const { subjectType } = OrderApprovalSubject

          const buyer = yield* party.create({ ...scope, kind: "organization", name: "Buyer Inc" })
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

          const { id: itemId } = yield* products.createProduct({
            ...scope,
            code: "MACHINE",
            name: "Machine",
            type: "service",
          })

          const draft = (currency: string, unitPrice: string) =>
            sales
              .createOrder({
                ...scope,
                customerId: customer.id,
                currency,
                lines: [{ itemId, quantity: "1", unitPrice }],
              })
              .pipe(Effect.map(({ id }) => id))

          const confirm = (orderId: string) =>
            sales.confirmOrder({
              ...scope,
              orderId,
              commandId: uuidv7(),
              correlationId: uuidv7(),
              idempotencyKey: `confirm-${orderId}`,
            })

          const ask = (orderId: string) => documents.requestOrderApproval({ ...scope, orderId })

          const requestOf = (subjectId: string) =>
            approvals
              .getForSubject({ ...scope, subjectType, subjectId })
              .pipe(Effect.map((request) => request!))

          const setRate = (rateDate: string, rate: string) =>
            rates.set({
              principal: director,
              tenantId,
              fromCurrency: "USD",
              toCurrency: "IDR",
              rateDate,
              rate,
            })

          const policy = yield* approvals.configurePolicy({
            ...scope,
            ...note,
            subjectType,
            steps: levels(50, 100, 500),
          })

          assert.deepStrictEqual(
            policy.steps.map(({ currency }) => currency),
            ["IDR", "IDR", "IDR", "IDR"],
          )

          // ---- Without a rate it is neither asked for nor confirmed, and nothing is left behind.
          const machine = yield* draft("USD", "400000.00")
          const noRate = yield* Effect.flip(ask(machine))
          assert.strictEqual(noRate._tag, "ApprovalRateMissing")
          assert.deepInclude(noRate, { fromCurrency: "USD", toCurrency: "IDR" })
          assert.strictEqual((yield* Effect.flip(confirm(machine)))._tag, "ApprovalRateMissing")
          assert.isNull(
            yield* approvals.getForSubject({ ...scope, subjectType, subjectId: machine }),
          )

          // ---- US$400,000 at Rp16,000 is above 500 million, and the request keeps how.
          yield* setRate("1970-01-01", "16000")
          const asked = yield* ask(machine)
          assert.deepStrictEqual([asked.amount, asked.currency], ["400000.00", "USD"])

          const request = yield* requestOf(machine)
          assert.deepStrictEqual(
            [
              request.amount,
              request.currency,
              request.converted,
              request.steps.map((step) => step.approverCapability),
            ],
            [
              million(6400),
              "IDR",
              { amount: "400000.00", currency: "USD", rate: "16000", rateDate: "1970-01-01" },
              [board],
            ],
          )

          yield* approvals.decide({
            principal: director,
            tenantId,
            requestId: request.id,
            decision: "approve",
          })

          // ---- A later rate takes no approval away, and decides about the next order.
          yield* TestClock.adjust("2 days")
          yield* setRate("1970-01-02", "20000.5")
          assert.strictEqual((yield* confirm(machine)).status, "confirmed")

          const next = yield* draft("USD", "100.00")
          yield* ask(next)
          assert.deepInclude(yield* requestOf(next), { amount: "2000050.00", currency: "IDR" })

          // An order in the base currency has no rate.
          const local = yield* draft("IDR", million(51))
          yield* ask(local)
          const own = yield* requestOf(local)
          assert.isNull(own.converted)
          assert.deepStrictEqual(
            own.steps.map((step) => step.approverCapability),
            [finance],
          )

          // ---- A credit limit counts the order at its value too: 400,000 dollars are not Rp400,000.
          const standing = yield* documents.setCreditLimit({
            ...scope,
            customerId: customer.id,
            creditLimit: million(8100),
          })

          assert.deepStrictEqual(
            [standing.confirmedNotInvoiced, standing.available],
            ["8000200000.00", "99800000.00"],
          )

          const over = yield* draft("USD", "5000.00")
          yield* ask(over)
          yield* approvals.decide({
            principal: director,
            tenantId,
            requestId: (yield* requestOf(over)).id,
            decision: "approve",
          })
          const past = yield* Effect.flip(confirm(over))
          assert.strictEqual(past._tag, "CreditLimitExceeded")
          assert.deepInclude(past, { orderTotal: "100002500.00" })
        }).pipe(Effect.provide(erpChainLayers(client, grantsOf(tenantId))))
      }),
    ),
  { timeout: 120_000 },
)

// ADR-0302
it.effect.skipIf(databaseUrl === undefined)(
  "gives a legal entity its own table, and the general one to every other, whatever its currency",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId: parent } = yield* seedErpFixture(client)

        const entity = (name: string) =>
          Effect.promise(() => seedLegalEntity(client, tenantId, name)).pipe(
            Effect.map(({ legalEntityId }) => legalEntityId),
          )

        const small = yield* entity("PT Anak")
        const abroad = yield* entity("Anak Pte Ltd")

        yield* Effect.gen(function* () {
          const approvals = yield* ApprovalService
          const rates = yield* ExchangeRateService
          const scope = { principal: seller, tenantId }
          const subjectType = "sales.test_order"

          const configure = (
            table: { readonly legalEntityId?: string; readonly currency?: string },
            steps: Parameters<ApprovalService["configurePolicy"]>[0]["steps"] = levels(
              50,
              100,
              500,
            ),
          ) =>
            approvals.configurePolicy({ ...scope, ...note, ...table, subjectType, steps: steps! })

          const reached = (legalEntityId: string | null, amount: string) =>
            approvals
              .submit({
                ...scope,
                subjectType,
                subjectId: uuidv7(),
                legalEntityId,
                amount,
                currency: null,
                reason: "order",
              })
              .pipe(
                Effect.map(({ amount: value, currency, steps }) => [
                  value,
                  currency,
                  ...steps.map((step) => step.approverCapability),
                ]),
              )

          const refusal = (failed: { readonly _tag: string }) =>
            "reason" in failed ? failed.reason : failed._tag

          yield* configure({})
          assert.deepStrictEqual(yield* reached(small, million(40)), [million(40), "IDR", staff])

          // ---- The own table of one entity: the same 40 million goes one level higher there.
          const both = yield* configure({ legalEntityId: small }, levels(20, 50, 100))
          assert.deepStrictEqual(
            [both.steps, both.entityPolicies].map((found) => found.length),
            [4, 1],
          )
          assert.deepInclude(both.entityPolicies[0], { legalEntityId: small, draft: null })
          assert.deepStrictEqual(yield* reached(small, million(40)), [million(40), "IDR", finance])
          assert.deepStrictEqual(yield* reached(small.toUpperCase(), million(40)), [
            million(40),
            "IDR",
            finance,
          ])
          assert.deepStrictEqual(yield* reached(parent, million(40)), [million(40), "IDR", staff])
          assert.deepStrictEqual(yield* reached(null, million(40)), [million(40), "IDR", staff])

          // ---- An entity that keeps its books in dollars follows the general limits at their value.
          yield* setBaseCurrency(client, abroad, "USD")
          assert.strictEqual(
            (yield* Effect.flip(reached(abroad, "4000.00")))._tag,
            "ApprovalRateMissing",
          )
          yield* rates.set({
            principal: director,
            tenantId,
            fromCurrency: "USD",
            toCurrency: "IDR",
            rateDate: "1970-01-01",
            rate: "16000",
          })
          assert.deepStrictEqual(yield* reached(abroad, "4000.00"), [million(64), "IDR", finance])

          // Now the general table has to say what its limits are in, and an own one cannot choose.
          assert.include(refusal(yield* Effect.flip(configure({}))), "different base currencies")
          assert.include(
            refusal(yield* Effect.flip(configure({ legalEntityId: abroad, currency: "IDR" }))),
            "in its base currency",
          )
          assert.include(
            refusal(yield* Effect.flip(configure({ legalEntityId: uuidv7() }))),
            "no base currency",
          )
          yield* configure({ currency: "IDR" })

          yield* configure({ legalEntityId: abroad }, [
            { above: "3000.00", approverCapability: board },
          ])
          assert.deepStrictEqual(yield* reached(abroad, "4000.00"), ["4000.00", "USD", board])
          assert.isFalse(
            yield* approvals.isRequired({
              ...scope,
              subjectType,
              legalEntityId: abroad,
              amount: "3000.00",
              currency: null,
            }),
          )

          // ---- A draft is tried only on the requests its table decides, at the value they had that day.
          const simulated = (legalEntityId: string | null, above: string, currency: string) =>
            Effect.gen(function* () {
              const step = { stepNumber: 1, above, upTo: null, currency, resolver: null }
              const steps = [{ ...step, approverCapability: board, scopeLegalEntityId: null }]

              const [draft] = yield* Effect.promise(
                () => client<{ id: string }[]>`
                  insert into approvals.approval_policy_drafts
                    (tenant_id, subject_type, legal_entity_id, steps, reason, created_by)
                  values (${tenantId}, ${subjectType}, ${legalEntityId}, ${JSON.stringify(steps)}::text::jsonb, 'Try', 'x')
                  returning id
                `,
              )

              const result = yield* approvals.simulatePolicy({ ...scope, draftId: draft!.id })

              return [result.requests, result.steps[0]!.requests]
            })

          assert.deepStrictEqual(yield* simulated(small, million(39), "IDR"), [3, 3])

          const inDollars = simulated(null, "3000.00", "USD")
          assert.strictEqual((yield* Effect.flip(inDollars))._tag, "ApprovalRateMissing")
          yield* Effect.promise(
            () => client`
              update approvals.approval_policy_drafts set closed_at = now(), closed_by = 'x'
              where legal_entity_id is null
            `,
          )
          yield* rates.set({
            principal: director,
            tenantId,
            fromCurrency: "IDR",
            toCurrency: "USD",
            rateDate: "1970-01-01",
            rate: "0.0001",
          })
          assert.deepStrictEqual(yield* inDollars, [2, 2])

          // ---- Back to the general table, with the reason kept.
          const followed = yield* approvals.followGeneralPolicy({
            ...scope,
            reason: "One rule for both",
            subjectType,
            legalEntityId: small,
          })

          assert.deepStrictEqual(
            followed.entityPolicies.map(({ legalEntityId }) => legalEntityId),
            [abroad],
          )
          assert.deepStrictEqual(yield* reached(small, million(40)), [million(40), "IDR", staff])

          const history = yield* Effect.promise(
            () => client`
              select legal_entity_id, before is null as first, after is null as last, reason
              from "authorization".rule_changes
              where tenant_id = ${tenantId} and legal_entity_id = ${small} order by created_at
            `,
          )

          assert.deepStrictEqual(
            history.map(({ first, last, reason }) => [first, last, reason]),
            [
              [true, false, note.reason],
              [false, true, "One rule for both"],
            ],
          )
        }).pipe(Effect.provide(erpChainLayers(client, grantsOf(tenantId))))
      }),
    ),
  { timeout: 120_000 },
)

const id = (suffix: number) => `018f4000-0000-7000-8000-${String(suffix).padStart(12, "0")}`

// ADR-0302
it.effect.skipIf(databaseUrl === undefined)(
  "names the currency of existing limits only where every legal entity has the same one",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { run, before, fromHere } = migrationSteps(client, "approval_limits_currency_entity")
        yield* before

        for (const [tenant, currencies] of [
          [1, ["IDR", "IDR"]],
          [2, ["IDR", "SGD"]],
        ] as const) {
          yield* run(`
            insert into auth.tenants (id, slug) values ('${id(tenant)}', 'grup-${tenant}');
            insert into approvals.approval_policies (tenant_id, subject_type)
            values ('${id(tenant)}', 'sales.order');
            insert into approvals.approval_policy_steps
              (tenant_id, subject_type, step_number, above, approver_capability)
            values ('${id(tenant)}', 'sales.order', 1, 100, 'sales.order.confirm'),
              ('${id(tenant)}', 'sales.order', 2, null, 'sales.order.cancel');`)

          for (const [index, currency] of currencies.entries()) {
            const key = tenant * 10 + index
            yield* run(`
              insert into party.parties (id, tenant_id, kind, name)
              values ('${id(key)}', '${id(tenant)}', 'organization', 'PT');
              insert into party.legal_entities (id, tenant_id, organization_party_id)
              values ('${id(key + 100)}', '${id(tenant)}', '${id(key)}');
              insert into accounting.legal_entity_accounting_configurations
                (tenant_id, legal_entity_id, base_currency, decimal_precision, fiscal_year_start_month)
              values ('${id(tenant)}', '${id(key + 100)}', '${currency}', 2, 1);`)
          }
        }

        yield* fromHere

        const steps = yield* run(
          `select currency from approvals.approval_policy_steps order by tenant_id, step_number`,
        )

        assert.deepStrictEqual(
          steps.map((step) => step["currency"]),
          ["IDR", null, null, null],
        )
      }),
    ),
  { timeout: 120_000 },
)
