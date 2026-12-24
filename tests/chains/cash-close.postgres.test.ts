import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import {
  LegalEntityDaysLive,
  PartyCapabilities,
  PartyService,
} from "../../erp/modules/party/mod.ts"
import {
  CashCloseService,
  CashClosesLive,
  cashCloseLines,
  SettlementCapabilities,
  SettlementService,
} from "../../erp/modules/settlement/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { AuthService, type AuthServiceContract } from "../../framework/modules/auth/mod.ts"
import { AuthorizationCapabilities } from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { partial } from "../support/partial.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

/** Runs an effect and gives the tag it is refused with, or null when it is done. */
const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

it("posts a deposit that balances whether cash is over, short, or missing", () => {
  const drawer = { drawerAccountId: "drawer", bankAccountId: "bank" }

  const sides = (expected: bigint, counted: bigint) =>
    cashCloseLines(drawer, expected, counted).map(({ debit, credit }) => [debit, credit])

  assert.deepStrictEqual(sides(10_000n, 10_000n), [
    ["100.00", "0"],
    ["0", "100.00"],
  ])
  assert.deepStrictEqual(sides(10_000n, 9_000n), [
    ["90.00", "0"],
    ["10.00", "0"],
    ["0", "100.00"],
  ])
  assert.deepStrictEqual(sides(10_000n, 10_500n), [
    ["105.00", "0"],
    ["0", "5.00"],
    ["0", "100.00"],
  ])
  assert.deepStrictEqual(sides(10_000n, 0n), [
    ["100.00", "0"],
    ["0", "100.00"],
  ])
  assert.deepStrictEqual(sides(0n, 0n), [])
})

const cashFixture = Effect.fnUntraced(function* (
  client: Parameters<Parameters<typeof withTemporaryDatabase>[1]>[0],
) {
  const access = yield* accessFixture(client, ["admin", "cashier", "supervisor"])
  const { authorization, roles, tenantId, people, allow, as } = access

  yield* allow(people.admin, [
    ...Object.values(AccountingCapabilities),
    ...Object.values(PartyCapabilities),
    ...Object.values(SettlementCapabilities),
    AuthorizationCapabilities.roleConfigure,
    AuthorizationCapabilities.roleAssign,
  ])
  yield* allow(people.supervisor, [
    SettlementCapabilities.cashCount,
    SettlementCapabilities.cashCloseApprove,
  ])

  const addEntity = (name: string) =>
    Effect.promise(() => seedLegalEntity(client, tenantId, name)).pipe(
      Effect.map(({ legalEntityId }) => legalEntityId),
    )

  const legalEntityId = yield* addEntity("PT Sini")
  const elsewhere = yield* addEntity("PT Sana")

  yield* Effect.promise(
    () => client`
      insert into accounting.accounting_periods (tenant_id, legal_entity_id, starts_on, ends_on)
      values (${tenantId}, ${legalEntityId}, '2026-01-01', '2026-12-31')
    `,
  )

  const role = yield* roles.create({
    ...as(people.admin),
    name: "Kasir",
    capabilities: [SettlementCapabilities.cashCount, AccountingCapabilities.documentJournalPost],
  })

  yield* roles.grant({
    ...as(people.admin),
    roleId: role.id,
    userAccountId: people.cashier,
    legalEntityId,
    reason: "Jabatan",
  })

  const chain = erpChainLayers(client, [], authorization)

  const tenantDay = Layer.succeed(
    AuthService,
    partial<AuthServiceContract>()({
      currentTenantDay: () => Effect.succeed({ date: "2026-12-10", timeZone: "UTC" }),
    }),
  )

  const days = LegalEntityDaysLive.pipe(Layer.provide(Layer.merge(chain, tenantDay)))
  const cash = CashClosesLive.pipe(Layer.provide(Layer.merge(chain, days)))

  return { people, as, legalEntityId, elsewhere, layer: Layer.merge(chain, cash) }
})

// [SET-CASH-1]
it.effect.skipIf(databaseUrl === undefined)(
  "closes a counted cash day, and has a second person decide a difference",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { people, as, legalEntityId, elsewhere, layer } = yield* cashFixture(client)

        yield* Effect.gen(function* () {
          const ledger = yield* GeneralLedgerService
          const settlement = yield* SettlementService
          const cash = yield* CashCloseService
          const party = yield* PartyService
          const entity = { ...as(people.admin), legalEntityId }
          const cashier = { ...as(people.cashier), legalEntityId }
          const supervisor = as(people.supervisor)

          const chart = yield* ledger.applyChartTemplate({ ...entity, template: "neutral_trading" })
          const overShort = chart.find(({ code }) => code === "5400")!.id

          const account = (code: string) =>
            ledger
              .createAccount({ ...as(people.admin), code, name: code, type: "asset" })
              .pipe(Effect.map(({ id }) => id))

          const drawerAccountId = yield* account("DRAWER")
          const bankAccountId = yield* account("BANK")

          const buyer = yield* party.create({
            ...as(people.admin),
            kind: "organization",
            name: "Pembeli",
          })

          yield* party.assignRole({
            ...as(people.admin),
            partyId: buyer.id,
            role: "customer",
          })

          const pay = (paymentDate: string, amount: string, cashAccountId = drawerAccountId) =>
            refusal(
              settlement.receivePayment({
                ...entity,
                partyId: buyer.id,
                paymentDate,
                amount,
                cashAccountId,
                allocations: [],
              }),
            )

          const balances = Effect.forEach([drawerAccountId, bankAccountId, overShort], (id) =>
            ledger.accountBalance({
              tenantId: entity.tenantId,
              legalEntityId,
              accountId: id,
              asOf: "2026-12-31",
            }),
          )

          assert.strictEqual(
            yield* refusal(cash.count({ ...cashier, day: "2026-12-08", counted: "0" })),
            "CashDrawerNotConfigured",
          )
          assert.strictEqual(
            yield* refusal(
              cash.configureDrawer({ ...entity, drawerAccountId, bankAccountId: drawerAccountId }),
            ),
            "CashCloseInvalid",
          )
          yield* cash.configureDrawer({ ...entity, drawerAccountId, bankAccountId })

          // ---- Cash that agrees closes the day and goes to the bank; a repeat posts nothing more.
          assert.strictEqual(yield* pay("2026-12-08", "100.00"), null)
          const count = { ...cashier, closeId: uuidv7(), day: "2026-12-08", counted: "100.00" }
          const agreed = yield* cash.count(count)
          assert.deepStrictEqual(
            [agreed.status, agreed.expected, agreed.difference, agreed.decidedBy],
            ["closed", "100.00", "0.00", null],
          )
          assert.deepStrictEqual(yield* cash.count(count), agreed)
          assert.strictEqual(
            yield* refusal(cash.count({ ...count, counted: "90.00" })),
            "SettlementIdInUse",
          )
          assert.deepStrictEqual(yield* balances, ["0.00", "100.00", "0.00"])

          // ---- A manual journal cannot move the drawer behind the count either.
          const journal = (postingDate: string, accountId: string) =>
            refusal(
              ledger.postManualEntry({
                ...entity,
                postingDate,
                reference: `${postingDate}/${accountId}`,
                lines: [
                  { accountId, debit: "1.00", credit: "0" },
                  { accountId: overShort, debit: "0", credit: "1.00" },
                ],
              }),
            )

          assert.deepStrictEqual(
            [
              yield* journal("2026-12-08", drawerAccountId),
              yield* journal("2026-12-08", bankAccountId),
            ],
            ["AccountDayClosed", null],
          )
          assert.deepStrictEqual(yield* balances, ["0.00", "101.00", "-1.00"])

          // ---- The closed day refuses the drawer, not the bank; the next day goes on.
          assert.deepStrictEqual(
            [
              yield* pay("2026-12-08", "5.00"),
              yield* pay("2026-12-07", "5.00"),
              yield* pay("2026-12-08", "7.00", bankAccountId),
              yield* pay("2026-12-09", "50.00"),
            ],
            ["CashDayClosed", "CashDayClosed", null, null],
          )

          const [received] = (yield* settlement.listPayments(entity)).filter(
            ({ amount }) => amount === "100.00",
          )

          // Undoing a payment moves the drawer too.
          assert.strictEqual(
            yield* refusal(
              settlement.reversePayment({
                ...as(people.admin),
                paymentId: received!.id,
                reversedOn: "2026-12-08",
                reason: "Salah catat",
              }),
            ),
            "CashDayClosed",
          )

          // ---- A difference waits for somebody else, and holds the day meanwhile.
          const short = { ...cashier, day: "2026-12-09", counted: "48.00" }
          assert.strictEqual(yield* refusal(cash.count(short)), "CashCloseInvalid")
          const waiting = yield* cash.count({ ...short, reason: "Kurang kembalian" })
          assert.deepStrictEqual(
            [waiting.status, waiting.difference, waiting.journalEntryId],
            ["counted", "-2.00", null],
          )
          assert.deepStrictEqual(
            [
              yield* pay("2026-12-09", "1.00"),
              yield* refusal(cash.count({ ...cashier, day: "2026-12-10", counted: "50.00" })),
              yield* refusal(cash.approve({ ...as(people.cashier), closeId: waiting.id })),
              yield* refusal(cash.approve({ ...supervisor, closeId: uuidv7() })),
            ],
            ["CashDayClosed", "CashCloseInvalid", "AuthorizationDenied", "CashCloseNotFound"],
          )

          // ---- Sent back, the day opens and is counted again, by the supervisor this time.
          yield* cash.sendBack({ ...supervisor, closeId: waiting.id, reason: "Hitung ulang" })
          assert.strictEqual(yield* pay("2026-12-09", "1.00"), null)

          const again = yield* cash.count({
            ...supervisor,
            legalEntityId,
            day: "2026-12-09",
            counted: "49.00",
            reason: "Masih kurang",
          })

          assert.strictEqual(
            yield* refusal(cash.approve({ ...supervisor, closeId: again.id })),
            "CashCloseInvalid",
          )
          const approve = cash.approve({ ...as(people.admin), closeId: again.id })
          const approved = yield* approve
          assert.deepStrictEqual(
            [approved.status, approved.decidedBy, yield* approve],
            ["closed", people.admin, approved],
          )
          assert.deepStrictEqual(yield* balances, ["0.00", "157.00", "1.00"])

          // ---- Only the last closed day opens again; its deposit stays.
          const reopen = (closeId: string) =>
            refusal(cash.reopen({ ...as(people.admin), closeId, reason: "Nota tertinggal" }))

          assert.deepStrictEqual(
            [yield* reopen(agreed.id), yield* reopen(again.id), yield* pay("2026-12-09", "3.00")],
            ["CashCloseInvalid", null, null],
          )
          const last = yield* cash.count({ ...cashier, day: "2026-12-09", counted: "3.00" })
          assert.deepStrictEqual([last.status, last.expected], ["closed", "3.00"])

          // ---- Not a later day, and not another entity's cash.
          assert.deepStrictEqual(
            [
              yield* refusal(cash.count({ ...cashier, day: "2026-12-11", counted: "0" })),
              yield* refusal(
                cash.count({
                  ...cashier,
                  legalEntityId: elsewhere,
                  day: "2026-12-09",
                  counted: "0",
                }),
              ),
            ],
            ["CashCloseInvalid", "AuthorizationDenied"],
          )

          const { drawer, closes } = yield* cash.list(entity)
          assert.deepStrictEqual(drawer, { drawerAccountId, bankAccountId })
          assert.deepStrictEqual(
            closes.map(({ day, status }) => [day, status]),
            [
              ["2026-12-09", "closed"],
              ["2026-12-09", "reopened"],
              ["2026-12-09", "returned"],
              ["2026-12-08", "closed"],
            ],
          )
        }).pipe(Effect.provide(layer))
      }),
    ),
  { timeout: 300_000 },
)
