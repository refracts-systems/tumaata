import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as TestClock from "effect/testing/TestClock"

import {
  AccountingCapabilities,
  ExchangeRateService,
  GeneralLedgerService,
} from "../../erp/modules/accounting/mod.ts"
import { BillingCapabilities } from "../../erp/modules/billing/mod.ts"
import { InsightsCapabilities, InsightsService } from "../../erp/modules/insights/mod.ts"
import { OrgUnitService, PartyCapabilities } from "../../erp/modules/party/mod.ts"
import { SalesCapabilities } from "../../erp/modules/sales/mod.ts"
import { SettlementCapabilities } from "../../erp/modules/settlement/mod.ts"
import { SituationsCapabilities, SituationsService } from "../../erp/modules/situations/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { ApprovalCapabilities, ApprovalService } from "../../framework/modules/approvals/mod.ts"
import {
  AuthorizationCapabilities,
  type CapabilityType,
} from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

/** Runs an effect and gives the tag it is refused with, or null when it is done. */
const refusal = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

/** The refusal of each effect, one after the other. */
const refusals = (effects: ReadonlyArray<Effect.Effect<unknown, { readonly _tag: string }>>) =>
  Effect.forEach(effects, refusal)

// ADR-0187 decision 10.
it.effect.skipIf(databaseUrl === undefined)(
  "marks the entity a limited person may not read in a consolidated read",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, roles, tenantId, people, allow, as } = yield* accessFixture(client, [
          "admin",
          "reader",
          "stranger",
        ])

        const reads = [
          AccountingCapabilities.legalEntityRead,
          AccountingCapabilities.ledgerRead,
          BillingCapabilities.documentRead,
          SalesCapabilities.orderRead,
          SettlementCapabilities.reportRead,
          InsightsCapabilities.kpiTargetSet,
        ]

        yield* allow(people.admin, [
          InsightsCapabilities.kpiTargetSet,
          AuthorizationCapabilities.roleConfigure,
          AuthorizationCapabilities.roleAssign,
          ...Object.values(AccountingCapabilities),
          ...Object.values(PartyCapabilities),
          BillingCapabilities.documentRead,
          SalesCapabilities.orderRead,
          SettlementCapabilities.reportRead,
        ])

        // Units, names, and rates are shared, so they need a tenant-wide grant of their own.
        const shared = [PartyCapabilities.partyRead, AccountingCapabilities.exchangeRateRead]
        yield* allow(people.reader, shared)
        yield* allow(people.stranger, shared)

        const admin = as(people.admin)

        yield* Effect.gen(function* () {
          const insights = yield* InsightsService
          const ledger = yield* GeneralLedgerService
          const rates = yield* ExchangeRateService
          const units = yield* OrgUnitService

          const root = yield* units.create({
            ...admin,
            kind: "group",
            name: "Grup",
            currency: "IDR",
          })

          const booksOf = Effect.fnUntraced(function* (name: string, amount: string) {
            const { legalEntityId } = yield* Effect.promise(() =>
              seedLegalEntity(client, tenantId, name),
            )

            const legal = { ...admin, legalEntityId }
            yield* Effect.promise(
              () => client`
                insert into accounting.accounting_periods
                  (tenant_id, legal_entity_id, starts_on, ends_on)
                values (${tenantId}, ${legalEntityId}, '2026-01-01', '2026-12-31')
              `,
            )
            yield* ledger.applyChartTemplate({ ...legal, template: "neutral_trading" })
            yield* units.assignLegalEntity({ ...legal, unitId: root.id })

            const chart = yield* ledger.listChart(admin)
            const account = (code: string) => chart.find((row) => row.code === code)!.id

            yield* ledger.postManualEntry({
              ...legal,
              postingDate: "2026-10-15",
              reference: `sale/${name}`,
              lines: [
                { accountId: account("1100"), debit: amount, credit: "0" },
                { accountId: account("4100"), debit: "0", credit: amount },
              ],
            })

            return legalEntityId
          })

          const here = yield* booksOf("PT Sini", "1000.00")
          const elsewhere = yield* booksOf("PT Sana", "200.00")

          // The hidden entity keeps other books, so its currency must not leak either.
          yield* Effect.promise(
            () => client`
              update accounting.legal_entity_accounting_configurations
              set base_currency = 'USD'
              where tenant_id = ${tenantId} and legal_entity_id = ${elsewhere}
            `,
          )
          yield* rates.set({
            ...admin,
            fromCurrency: "USD",
            toCurrency: "IDR",
            rateDate: "2026-09-30",
            rate: "10",
          })

          const role = yield* roles.create({ ...admin, name: "Pembaca", capabilities: reads })

          yield* roles.grant({
            ...admin,
            roleId: role.id,
            userAccountId: people.reader,
            legalEntityId: here,
            reason: "Jabatan",
          })

          const period = "2026-10"
          const month = { from: "2026-10-01", to: "2026-10-31" }

          const groupOf = (person: string) => {
            const scope = { ...as(person), unitId: root.id }

            return Effect.all([
              insights.groupKpis({ ...scope, period }),
              insights.groupStatements({ ...scope, ...month }),
            ])
          }

          const [allKpis, allStatements] = yield* groupOf(people.admin)
          assert.strictEqual(allKpis.totals["cash"], "3000.00")
          assert.strictEqual(allStatements.totals["revenue"], "3000.00")

          const [kpis, statements] = yield* groupOf(people.reader)

          for (const { entities } of [kpis, statements]) {
            const byId = new Map(entities.map((entry) => [entry.legalEntityId, entry]))
            const left = byId.get(elsewhere)!

            assert.strictEqual(byId.get(here)!.status, "ok")
            assert.deepStrictEqual(
              [left.status, left.reason, left.currency, left.rate],
              ["denied", "denied", null, null],
            )
            // Left out, never zero.
            assert.isEmpty(
              [...Object.values(left.figures), ...Object.values(left.translated)].filter(
                (figure) => figure !== null,
              ),
            )
          }

          assert.deepStrictEqual([kpis.totals["cash"], kpis.complete["cash"]], ["1000.00", false])
          assert.deepStrictEqual(
            [statements.totals["revenue"], statements.complete["revenue"]],
            ["1000.00", false],
          )

          // ---- One entity: its KPIs and their detail in it, and nothing of another one.
          const reader = as(people.reader)
          const own = yield* insights.kpis({ ...reader, legalEntityId: here, period })
          assert.deepStrictEqual([own.cash.status, own.cash.value], ["ok", "1000.00"])

          assert.deepStrictEqual(
            yield* refusals([
              insights.kpiDetail({ ...reader, legalEntityId: here, period, kpi: "cash" }),
              insights.kpis({ ...reader, legalEntityId: elsewhere, period }),
              insights.kpiDetail({ ...reader, legalEntityId: elsewhere, period, kpi: "cash" }),
              groupOf(people.stranger),
            ]),
            [null, "AuthorizationDenied", "AuthorizationDenied", "AuthorizationDenied"],
          )

          // ---- [INS-TARGET-1] [INS-TARGET-2] Targets of that entity too; a unit needs the whole tenant.
          const target = {
            ...reader,
            kpi: "cash" as const,
            fromPeriod: period,
            toPeriod: null,
            amount: "900.00",
            currency: "IDR",
            direction: "at_least" as const,
            tolerancePercent: 0,
            reason: "Rencana",
            expectedVersion: 0,
          }

          assert.deepStrictEqual(
            yield* refusals([
              insights.setKpiTarget({ ...target, legalEntityId: here }),
              insights.setKpiTarget({ ...target, legalEntityId: elsewhere }),
              insights.setKpiTarget({ ...target, unitId: root.id }),
              insights.listKpiTargets({ ...reader, legalEntityId: elsewhere }),
            ]),
            [null, "AuthorizationDenied", "AuthorizationDenied", "AuthorizationDenied"],
          )
        }).pipe(Effect.provide(erpChainLayers(client, [], authorization)))
      }),
    ),
  { timeout: 60_000 },
)

// ADR-0187 decision 10.
it.effect.skipIf(databaseUrl === undefined)(
  "tells and lets people act on the situations of their legal entity only",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, roles, tenantId, people, allow, as } = yield* accessFixture(client, [
          "admin",
          "here",
          "elsewhere",
          "requester",
        ])

        const approve = "procurement.purchase_order.approve" satisfies CapabilityType

        const limitable = [
          SituationsCapabilities.situationRead,
          SituationsCapabilities.situationAssign,
          SituationsCapabilities.flowOwn,
          SituationsCapabilities.flowSupervise,
          SituationsCapabilities.calendarConfigure,
          ApprovalCapabilities.requestRead,
        ]

        yield* allow(people.admin, [
          AuthorizationCapabilities.roleConfigure,
          AuthorizationCapabilities.roleAssign,
          ApprovalCapabilities.policyConfigure,
          SituationsCapabilities.situationDetect,
          ...limitable,
        ])

        const admin = as(people.admin)
        const limited = as(people.here)

        yield* Effect.gen(function* () {
          const approvals = yield* ApprovalService
          const situations = yield* SituationsService

          const entity = (name: string) =>
            Effect.promise(() => seedLegalEntity(client, tenantId, name)).pipe(
              Effect.map(({ legalEntityId }) => legalEntityId),
            )

          const here = yield* entity("PT Sini")
          const elsewhere = yield* entity("PT Sana")

          const role = yield* roles.create({
            ...admin,
            name: "Pemilik alur",
            capabilities: limitable,
          })

          for (const [userAccountId, legalEntityId] of [
            [people.here, here],
            [people.elsewhere, elsewhere],
          ] as const) {
            yield* roles.grant({
              ...admin,
              roleId: role.id,
              userAccountId,
              legalEntityId,
              reason: "Jabatan",
            })
            // Each follows the flow; following is allowed to who reads it somewhere.
            yield* situations.follow({ ...as(userAccountId), flowType: "procure_to_pay" })
          }

          yield* approvals.configurePolicy({
            reason: "Agreed with finance",
            ...admin,
            subjectType: "test.order",
            steps: [{ above: "0.00", approverCapability: approve }],
          })

          const ask = (legalEntityId: string | null) =>
            approvals
              .submit({
                ...as(people.requester),
                subjectType: "test.order",
                subjectId: uuidv7(),
                legalEntityId,
                amount: "100.00",
                currency: null,
                reason: "order",
              })
              .pipe(Effect.map(({ id }) => id))

          const [inHere, inElsewhere, withoutEntity] = yield* Effect.all([
            ask(here),
            ask(elsewhere),
            ask(null),
          ])

          yield* TestClock.setTime(Date.parse("2100-01-15T03:00:00.000Z"))
          const at = "2100-01-15T03:00:00.000Z"

          const detect = (legalEntityId: string) =>
            situations.detect({ ...admin, legalEntityId, type: "approval_waiting", at })

          const open = (scope: typeof admin, legalEntityId?: string) =>
            situations
              .list({
                ...scope,
                status: "open",
                ...(legalEntityId === undefined ? undefined : { legalEntityId }),
              })
              .pipe(
                Effect.map((rows) =>
                  rows.map((row) => [row.subjectId, row.legalEntityId] as const).toSorted(),
                ),
              )

          // ---- A request opens in its own entity; one without an entity, in the first that looks,
          // and a run for another entity neither moves nor resolves it.
          const pairs: ReadonlyArray<readonly [string, string]> = [
            [inHere, here],
            [inElsewhere, elsewhere],
            [withoutEntity, here],
          ]

          const expected = pairs.toSorted()

          for (const round of [1, 2]) {
            yield* detect(here)
            yield* detect(elsewhere)
            assert.deepStrictEqual(yield* open(admin), expected, `round ${round}`)
          }

          const own = expected.filter(([, legalEntityId]) => legalEntityId === here)
          assert.deepStrictEqual(yield* open(limited), own)
          assert.deepStrictEqual(yield* open(limited, here), own)
          assert.strictEqual(yield* refusal(open(limited, elsewhere)), "AuthorizationDenied")

          // ---- Followers and the people it escalates to are those of the situation's entity.
          const told = (person: string) =>
            situations
              .listInbox(as(person))
              .pipe(
                Effect.map((items) =>
                  items
                    .map((item): readonly [string, string] => [item.kind, item.subjectId])
                    .toSorted(),
                ),
              )

          const opened = (ids: ReadonlyArray<string>) =>
            ids.map((id): readonly [string, string] => ["opened", id]).toSorted()

          assert.deepStrictEqual(yield* told(people.here), opened([inHere, withoutEntity]))
          assert.deepStrictEqual(yield* told(people.elsewhere), opened([inElsewhere]))

          yield* situations.advanceEscalations({
            ...admin,
            legalEntityId: elsewhere,
            at: "2100-02-15T03:00:00.000Z",
          })

          assert.isTrue((yield* told(people.elsewhere)).some(([kind]) => kind === "escalated"))
          assert.deepStrictEqual(yield* told(people.here), opened([inHere, withoutEntity]))

          // ---- Next steps, owners, and calendars.
          const rows = yield* situations.list({ ...admin, status: "open" })
          const idOf = (subjectId: string) => rows.find((row) => row.subjectId === subjectId)!.id
          const situationIds = [idOf(inHere), idOf(inElsewhere)]

          assert.deepStrictEqual(
            (yield* situations.suggestNextSteps({ ...limited, situationIds })).map(
              ({ target }) => target.id,
            ),
            [inHere],
          )

          assert.deepStrictEqual(yield* situations.listAssignees(limited), [people.admin])
          assert.deepStrictEqual(
            (yield* situations.listAssignees({ ...limited, legalEntityId: here })).toSorted(),
            [people.admin, people.here].toSorted(),
          )

          const assign = (scope: typeof admin, ids: ReadonlyArray<string>, ownerId: string) =>
            situations.assign({ ...scope, situationIds: ids, ownerId })

          const weekdays = [1, 2, 3, 4, 5]

          const configure = (legalEntityId: string) =>
            situations.configureCalendar({
              ...limited,
              legalEntityId,
              weekdays,
              nonWorkingDays: [],
            })

          assert.deepStrictEqual(
            yield* refusals([
              situations.listAssignees({ ...limited, legalEntityId: elsewhere }),
              assign(limited, situationIds, people.here),
              assign(admin, situationIds, people.here),
              assign(limited, [idOf(inHere)], people.here),
              configure(elsewhere),
              configure(here),
              situations.getCalendar({ ...limited, legalEntityId: elsewhere }),
              situations.getCalendar({ ...limited, legalEntityId: here }),
              situations.detectionTimes({ ...limited, legalEntityId: elsewhere }),
              situations.detectionTimes({ ...limited, legalEntityId: here }),
            ]),
            [
              "AuthorizationDenied",
              "AuthorizationDenied",
              "OwnerNotEligible",
              null,
              "AuthorizationDenied",
              null,
              "AuthorizationDenied",
              null,
              "AuthorizationDenied",
              null,
            ],
          )

          assert.deepStrictEqual(
            (yield* situations.list({ ...admin, ownerId: people.here })).map(
              (row) => row.subjectId,
            ),
            [inHere],
          )
        }).pipe(Effect.provide(erpChainLayers(client, [], authorization)))
      }),
    ),
  { timeout: 60_000 },
)
