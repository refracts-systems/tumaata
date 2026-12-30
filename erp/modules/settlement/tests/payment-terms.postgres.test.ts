import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import { runMigrations } from "../../../../framework/platform/mod.ts"
import { seedErpFixture } from "../../../../tests/support/erp-fixture.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { PartyCapabilities, PartyService } from "../../party/mod.ts"
import { PaymentTermNotFound, SettlementCapabilities, SettlementService } from "../mod.ts"
import { ruleChangesOf } from "../../../../tests/support/rule-changes.ts"

const databaseUrl = process.env["DATABASE_URL"]
const principal = { userAccountId: "terms-admin", sessionId: "terms-admin-session" }
const reader = { userAccountId: "terms-reader", sessionId: "terms-reader-session" }
const outsider = { userAccountId: "terms-outsider", sessionId: "terms-outsider-session" }

// [SET-TERM-1]
it.effect.skipIf(databaseUrl === undefined)(
  "lists payment terms with their use per side and changes their name and days",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId } = yield* seedErpFixture(client)
        const { tenantId: otherTenantId } = yield* seedErpFixture(client)

        const { paymentTermRead, paymentTermConfigure } = SettlementCapabilities

        const grants = [
          ...[...Object.values(PartyCapabilities), paymentTermRead, paymentTermConfigure].flatMap(
            (capability) =>
              [tenantId, otherTenantId].map((tenant) => ({
                userAccountId: principal.userAccountId,
                tenantId: tenant,
                capability,
              })),
          ),
          { userAccountId: reader.userAccountId, tenantId, capability: paymentTermRead },
        ]

        yield* Effect.gen(function* () {
          const party = yield* PartyService
          const settlement = yield* SettlementService
          const scope = { principal, tenantId }
          const reason = "Rapat keuangan"

          const net30 = yield* settlement.createPaymentTerm({
            ...scope,
            code: "n30",
            name: "30 hari",
            netDays: 30,
          })

          const cash = yield* settlement.createPaymentTerm({
            ...scope,
            code: "cash",
            name: "Tunai",
            netDays: 0,
          })

          const trader = yield* party.create({
            ...scope,
            kind: "organization",
            name: "PT Dua Sisi",
          })

          const buyer = yield* party.create({ ...scope, kind: "organization", name: "PT Pembeli" })

          for (const [partyId, side] of [
            [trader.id, "receivable"],
            [trader.id, "payable"],
            [buyer.id, "receivable"],
          ] as const) {
            yield* settlement.assignPartyTerm({
              ...scope,
              reason,
              partyId,
              side,
              paymentTermId: net30.id,
            })
          }

          // SET-TERM-2: a party can be taken off its term, on one side only, and given one again.
          const supplierSide = { ...scope, reason, partyId: trader.id, side: "payable" as const }

          const termsOf = settlement
            .listPartyTerms({ ...scope, partyIds: [trader.id] })
            .pipe(Effect.map((terms) => terms.map((term) => term.side).toSorted()))

          assert.instanceOf(
            yield* Effect.flip(
              settlement.clearPartyTerm({
                ...supplierSide,
                principal: reader,
              }),
            ),
            AuthorizationDenied,
          )
          yield* settlement.clearPartyTerm(supplierSide)
          yield* settlement.clearPartyTerm(supplierSide)
          assert.deepStrictEqual(yield* termsOf, ["receivable"])
          yield* settlement.assignPartyTerm({
            ...supplierSide,
            paymentTermId: net30.id,
          })

          const change = { reason, paymentTermId: net30.id, name: "45 hari", netDays: 45 }

          const refusedChange = yield* Effect.flip(
            settlement.changePaymentTerm({
              principal: reader,
              tenantId,
              ...change,
            }),
          )

          assert.instanceOf(refusedChange, AuthorizationDenied)
          assert.instanceOf(
            yield* Effect.flip(settlement.listPaymentTerms({ principal: outsider, tenantId })),
            AuthorizationDenied,
          )

          // Another tenant neither sees the term nor changes it by its id.
          const foreign = { principal, tenantId: otherTenantId }
          assert.deepStrictEqual(yield* settlement.listPaymentTerms(foreign), [])
          assert.instanceOf(
            yield* Effect.flip(
              settlement.changePaymentTerm({
                ...foreign,
                ...change,
              }),
            ),
            PaymentTermNotFound,
          )

          assert.deepStrictEqual(
            yield* settlement.changePaymentTerm({
              ...scope,
              ...change,
            }),
            {
              ...net30,
              name: "45 hari",
              netDays: 45,
            },
          )

          // ADR-0277: both keep why; taking a term away twice is one change.
          assert.deepStrictEqual(yield* ruleChangesOf(client, "settlement.payment_term"), [
            {
              subject: net30.id,
              legalEntityId: null,
              before: { name: "30 hari", netDays: 30 },
              after: { name: "45 hari", netDays: 45 },
              reason,
            },
          ])

          const held = { paymentTermId: net30.id, code: net30.code }
          assert.deepStrictEqual(
            (yield* ruleChangesOf(client, "settlement.party_term"))
              .filter(({ subject }) => subject === `${trader.id}/payable`)
              .map(({ before, after }) => [before, after]),
            [
              [null, held],
              [held, null],
              [null, held],
            ],
          )
          assert.deepStrictEqual(
            yield* settlement.listPaymentTerms({ principal: reader, tenantId }),
            [
              { ...cash, receivableParties: 0, payableParties: 0 },
              {
                ...net30,
                name: "45 hari",
                netDays: 45,
                receivableParties: 2,
                payableParties: 1,
              },
            ],
          )
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 180_000 },
)
