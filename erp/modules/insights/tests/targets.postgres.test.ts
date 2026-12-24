import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as TestClock from "effect/testing/TestClock"

import { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import { runMigrations } from "../../../../framework/platform/mod.ts"
import { seedErpFixture, seedLegalEntity } from "../../../../tests/support/erp-fixture.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { postgresConstraint } from "../../../../tests/support/postgres-error.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { AccountingCapabilities, GeneralLedgerService } from "../../accounting/mod.ts"
import { BillingCapabilities } from "../../billing/mod.ts"
import { OrgUnitService, PartyCapabilities } from "../../party/mod.ts"
import { SettlementCapabilities } from "../../settlement/mod.ts"
import { InsightsCapabilities, InsightsService, KpiTargetVersionConflict } from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const director = person("director")
const manager = person("manager")

// [INS-TARGET-1] [INS-TARGET-2] ADR-0201
it.effect.skipIf(databaseUrl === undefined)(
  "holds each month against the target that applied to it, for a legal entity and for a unit",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)
        const second = yield* Effect.promise(() => seedLegalEntity(client, tenantId, "Second"))

        const grants = [
          ...[
            AccountingCapabilities,
            BillingCapabilities,
            PartyCapabilities,
            SettlementCapabilities,
            InsightsCapabilities,
          ]
            .flatMap((owner) => Object.values(owner))
            .map((capability) => ({ userAccountId: director.userAccountId, tenantId, capability })),
          {
            userAccountId: manager.userAccountId,
            tenantId,
            capability: InsightsCapabilities.kpiTargetSet,
          },
        ]

        yield* Effect.gen(function* () {
          const insights = yield* InsightsService
          const units = yield* OrgUnitService
          const ledger = yield* GeneralLedgerService
          const scope = { principal: director, tenantId }

          yield* TestClock.setTime(Date.parse("2026-10-20T03:00:00.000Z"))
          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })

          const target = {
            principal: manager,
            tenantId,
            legalEntityId,
            kpi: "netSales" as const,
            fromPeriod: "2026-01",
            toPeriod: null,
            amount: "100.00",
            currency: "IDR",
            direction: "at_least" as const,
            tolerancePercent: 10,
            reason: "Rencana 2026",
            expectedVersion: 0,
          }

          const targetsOf = (period: string) =>
            insights
              .kpis({ ...scope, legalEntityId, period })
              .pipe(Effect.map(({ targets }) => targets))

          // Nobody set one: the figure has no target, which is not a target it misses.
          assert.isNull((yield* targetsOf("2026-09")).netSales)

          // ---- Setting one needs its own permission, not the one that reads the figures.
          const first = yield* insights.setKpiTarget(target)
          assert.deepStrictEqual([first.version, first.setBy, first.corrects], [1, "manager", true])

          const { legalEntityId: _entity, ...unbound } = target

          assert.instanceOf(
            yield* Effect.flip(
              insights.setKpiTarget({
                ...target,
                principal: person("someone"),
                expectedVersion: 1,
              }),
            ),
            AuthorizationDenied,
          )

          // ---- From this month on: the month before keeps what applied to it.
          assert.instanceOf(
            yield* Effect.flip(insights.setKpiTarget({ ...target, amount: "1.00" })),
            KpiTargetVersionConflict,
          )

          const next = yield* insights.setKpiTarget({
            ...target,
            fromPeriod: "2026-10",
            amount: "0.00",
            expectedVersion: 1,
          })

          assert.deepStrictEqual([next.version, next.corrects], [2, false])

          const september = (yield* targetsOf("2026-09")).netSales
          const october = (yield* targetsOf("2026-10")).netSales
          assert.deepStrictEqual(
            [september, october].map((status) => [
              status?.amount,
              status?.result,
              status?.difference,
              status?.final,
            ]),
            [
              ["100.00", "missed", "-100.00", true],
              ["0.00", "met", "0.00", false],
            ],
          )

          const detail = yield* insights.kpiDetail({
            ...scope,
            legalEntityId,
            kpi: "netSales",
            period: "2026-10",
          })

          assert.deepStrictEqual(
            [
              detail.trend.slice(-2).map((month) => month.target),
              detail.targets.map(({ version }) => version),
            ],
            [
              ["100.00", "0.00"],
              [2, 1],
            ],
          )

          const immutable = yield* Effect.promise(() =>
            client`update insights.kpi_targets set amount = 5`.then(
              () => undefined,
              postgresConstraint,
            ),
          )

          assert.strictEqual(immutable, "kpi_targets_immutable")

          // ---- A unit has its own target; those of its entities are not added up.
          const root = yield* units.create({
            ...scope,
            kind: "group",
            name: "Grup",
            currency: "IDR",
          })

          yield* units.assignLegalEntity({ ...scope, legalEntityId, unitId: root.id })

          const groupTarget = insights
            .groupKpis({ ...scope, unitId: root.id, period: "2026-09" })
            .pipe(Effect.map(({ targets }) => targets.netSales))

          assert.isNull(yield* groupTarget)
          yield* insights.setKpiTarget({
            ...unbound,
            ...scope,
            unitId: root.id,
            direction: "at_most",
            amount: "500.00",
          })
          assert.deepStrictEqual(
            yield* groupTarget.pipe(Effect.map((status) => [status?.amount, status?.result])),
            ["500.00", "met"],
          )

          // An entity that cannot be translated makes the figure incomplete, so nothing is concluded.
          yield* Effect.promise(
            () => client`
              update accounting.legal_entity_accounting_configurations set base_currency = 'USD'
              where legal_entity_id = ${second.legalEntityId}
            `,
          )
          yield* units.assignLegalEntity({
            ...scope,
            legalEntityId: second.legalEntityId,
            unitId: root.id,
          })
          assert.strictEqual((yield* groupTarget)?.result, "unknown")

          assert.deepStrictEqual(
            (yield* insights.listKpiTargets({ ...scope, unitId: root.id })).map(
              ({ amount }) => amount,
            ),
            ["500.00"],
          )
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 120_000 },
)
