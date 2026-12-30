import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type { Sql } from "postgres"

import { addDays, uuidv7 } from "../../../framework/foundation/mod.ts"
import {
  AuthorizationCapabilities,
  type CapabilityType,
} from "../../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../../../tests/support/access-fixture.ts"
import { type EmailReplySetting, makeEmailProvider } from "../../../tests/support/email-provider.ts"
import { seedLegalEntity } from "../../../tests/support/erp-fixture.ts"
import { erpChainLayers } from "../../../tests/support/erp-layers.ts"
import { partial } from "../../../tests/support/partial.ts"
import { withTemporaryDatabase } from "../../../tests/support/postgres-database.ts"
import { AccountingCapabilities, GeneralLedgerService } from "../../modules/accounting/mod.ts"
import { BillingCapabilities, BillingOpeningService } from "../../modules/billing/mod.ts"
import {
  CommunicationAttemptLogLive,
  CommunicationCapabilities,
  PaymentPromiseService,
  ReminderLive,
  ReminderService,
} from "../../modules/communication/mod.ts"
import {
  LegalEntityDayService,
  PartyCapabilities,
  PartyContactService,
  PartyService,
} from "../../modules/party/mod.ts"
import { ProcessLive } from "../../modules/process/mod.ts"
import { SettlementCapabilities, SettlementService } from "../../modules/settlement/mod.ts"
import { SituationsCapabilities, SituationsService } from "../../modules/situations/mod.ts"
import { runRemindersOnce } from "./reminders.ts"

const databaseUrl = process.env["DATABASE_URL"]
const sender = { senderId: "tumaata", address: "erp@example.com" }

/** What a clerk needs in the one legal entity they work for. */
const clerkMay: ReadonlyArray<CapabilityType> = [
  AccountingCapabilities.legalEntityRead,
  BillingCapabilities.documentRead,
  SettlementCapabilities.reportRead,
  CommunicationCapabilities.reminderRead,
  CommunicationCapabilities.reminderRunStart,
  CommunicationCapabilities.reminderHoldSet,
]

const workerMay = [
  AccountingCapabilities.legalEntityRead,
  BillingCapabilities.documentRead,
  SettlementCapabilities.reportRead,
  PartyCapabilities.partyRead,
  CommunicationCapabilities.communicationSend,
]

type Fixture = Effect.Success<ReturnType<typeof accessFixture<"admin" | "clerk" | "worker">>>

/** Messages start at the database's own time, so the fixture lives on the real day too. */
const startDay = new Date().toISOString().slice(0, 10)

const makeScenario = Effect.fnUntraced(function* (client: Sql, fixture: Fixture) {
  const { tenantId, people, as, allow, roles } = fixture
  const admin = as(people.admin)
  const clerk = as(people.clerk)
  const day = { today: startDay }

  yield* allow(people.admin, [
    AuthorizationCapabilities.roleConfigure,
    AuthorizationCapabilities.roleAssign,
    ...Object.values(AccountingCapabilities),
    ...Object.values(BillingCapabilities),
    ...Object.values(PartyCapabilities),
    ...Object.values(SettlementCapabilities),
    ...Object.values(CommunicationCapabilities),
    ...Object.values(SituationsCapabilities),
  ])
  yield* allow(people.clerk, [PartyCapabilities.partyRead])
  yield* allow(people.worker, workerMay)

  const [here, elsewhere] = yield* Effect.promise(() =>
    Promise.all(["PT Sini", "PT Sana"].map((name) => seedLegalEntity(client, tenantId, name))),
  )

  const role = yield* roles.create({ ...admin, name: "Piutang", capabilities: clerkMay })

  yield* roles.grant({
    ...admin,
    roleId: role.id,
    userAccountId: people.clerk,
    legalEntityId: here!.legalEntityId,
    reason: "Jabatan",
  })

  const reply: EmailReplySetting = { now: "accepted" }
  const provider = makeEmailProvider(reply)
  const chain = erpChainLayers(client, [], fixture.authorization)
  const process = ProcessLive.pipe(Layer.provide(chain))

  const reminders = ReminderLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        chain,
        process,
        Layer.succeed(
          LegalEntityDayService,
          partial<LegalEntityDayService>()({
            current: ({ legalEntityId }: { readonly legalEntityId: string }) =>
              Effect.sync(() => ({ legalEntityId, timeZone: "UTC", own: false, ...day })),
          }),
        ),
        CommunicationAttemptLogLive.pipe(Layer.provide(chain)),
      ),
    ),
  )

  const layers = Layer.mergeAll(chain, process, reminders, provider.layer)

  return {
    admin,
    clerk,
    day,
    reply,
    layers,
    sent: provider.sent,
    here: here!.legalEntityId,
    elsewhere: elsewhere!.legalEntityId,
    /** Brings the next attempt forward, as the passing of its backoff would. */
    makeDue: Effect.promise(
      async () =>
        await client`update process.jobs set scheduled_at = now() - interval '1 minute'
          where job_type = 'communication.reminder.send' and status = 'pending'`,
    ),
    pass: runRemindersOnce({
      principal: as(people.worker).principal,
      tenantId,
      workerId: "reminder-test",
      sender,
    }),
  }
})

type Scenario = Effect.Success<ReturnType<typeof makeScenario>>

/** Books with opening invoices, the shortest way to an overdue customer. */
const makeBooks = Effect.fnUntraced(function* (
  client: Sql,
  { admin, here, elsewhere, clerk }: Scenario,
) {
  const ledger = yield* GeneralLedgerService
  const opening = yield* BillingOpeningService
  const party = yield* PartyService
  const contacts = yield* PartyContactService
  const settlement = yield* SettlementService
  const reminders = yield* ReminderService

  yield* Effect.forEach([here, elsewhere], (legalEntityId) =>
    Effect.promise(
      async () =>
        await client`
          insert into accounting.accounting_periods (tenant_id, legal_entity_id, starts_on, ends_on)
          values (${admin.tenantId}, ${legalEntityId}, ${addDays(startDay, -90)},
            ${addDays(startDay, 90)})`,
    ).pipe(
      Effect.andThen(
        ledger.applyChartTemplate({ ...admin, legalEntityId, template: "neutral_trading" }),
      ),
    ),
  )

  const customer = Effect.fnUntraced(function* (name: string, email?: string) {
    const { id: partyId } = yield* party.create({ ...admin, kind: "organization", name })

    const contact =
      email === undefined
        ? null
        : yield* contacts.addContact({ ...admin, partyId, name: "Keuangan", email })

    return { partyId, contactId: contact?.id ?? uuidv7(), address: email ?? "none@example.com" }
  })

  const invoice = Effect.fnUntraced(function* (
    partyId: string,
    number: string,
    daysOverdue: number,
    openAmount: string,
    legalEntityId = here,
  ) {
    const invoiceId = uuidv7()

    yield* opening.loadItem({
      ...admin,
      legalEntityId,
      invoiceId,
      kind: number.startsWith("CN") ? "customer_credit_note" : "customer_invoice",
      partyId,
      number,
      invoiceDate: addDays(startDay, -60),
      dueDate: number.startsWith("CN") ? null : addDays(startDay, -daysOverdue),
      currency: "IDR",
      openAmount,
      openedOn: startDay,
    })

    return invoiceId
  })

  const pay = (partyId: string, invoiceId: string, amount: string) =>
    settlement.receivePayment({
      ...admin,
      legalEntityId: here,
      partyId,
      paymentDate: startDay,
      amount,
      allocations: [{ invoiceId, amount }],
    })

  const proposal = reminders.propose({ ...clerk, legalEntityId: here })

  /** The proposal as [customer, reason, level, amount], in the order of the given customers. */
  const proposed = (partyIds: ReadonlyArray<string>) =>
    proposal.pipe(
      Effect.map(({ customers }) =>
        partyIds.map((partyId) => {
          const row = customers.find((entry) => entry.partyId === partyId)

          return row === undefined ? null : [row.leftOut, row.level, row.amount]
        }),
      ),
    )

  return { reminders, settlement, customer, invoice, pay, proposal, proposed }
})

type Books = Effect.Success<ReturnType<typeof makeBooks>>

const withBooks = <A, E>(
  use: (
    scenario: Scenario & Books & { readonly client: Sql },
  ) => Effect.Effect<A, E, Layer.Success<Scenario["layers"]>>,
) =>
  withTemporaryDatabase(databaseUrl!, (client) =>
    Effect.gen(function* () {
      const fixture = yield* accessFixture(client, ["admin", "clerk", "worker"])
      const scenario = yield* makeScenario(client, fixture)

      return yield* Effect.flatMap(makeBooks(client, scenario), (books) =>
        use({ ...scenario, ...books, client }),
      ).pipe(Effect.provide(scenario.layers))
    }),
  )

const tagOf = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
  Effect.flip(effect).pipe(Effect.map(({ _tag }) => _tag))

it.effect.skipIf(databaseUrl === undefined)(
  "proposes, sends what is still owed at that moment, and says what was left out",
  () =>
    withBooks((scenario) =>
      Effect.gen(function* () {
        const { reminders, clerk, here, day, sent } = scenario
        const buyer = yield* scenario.customer("PT <b>Pembeli</b>", "keuangan@pembeli.test")
        const payer = yield* scenario.customer("PT Pembayar", "keuangan@pembayar.test")
        const silent = yield* scenario.customer("PT Tanpa Alamat")
        const credited = yield* scenario.customer("PT Kredit", "keuangan@kredit.test")
        const old = yield* scenario.invoice(buyer.partyId, "INV-OLD", 40, "1500000.50")
        const recent = yield* scenario.invoice(buyer.partyId, "INV-NEW", 10, "200.00")
        const paidLater = yield* scenario.invoice(payer.partyId, "INV-PAY", 5, "90.00")
        yield* scenario.invoice(silent.partyId, "INV-SIL", 5, "10.00")
        yield* scenario.invoice(credited.partyId, "INV-CRE", 5, "50.00")
        yield* scenario.invoice(credited.partyId, "CN-1", 0, "50.00")

        const everyone = [buyer, payer, silent, credited].map(({ partyId }) => partyId)

        assert.deepStrictEqual(yield* scenario.proposed(everyone), [
          [null, 1, "1500200.50"],
          [null, 1, "90.00"],
          ["no-address", 1, "10.00"],
          ["covered-by-credit", 1, "50.00"],
        ])

        const { customers } = yield* scenario.proposal
        assert.strictEqual(
          customers.find((row) => row.partyId === buyer.partyId)?.suggestedContactId,
          buyer.contactId,
        )

        const runId = uuidv7()

        const request = {
          ...clerk,
          legalEntityId: here,
          runId,
          messages: [
            { ...buyer, invoiceIds: [old, recent] },
            { ...payer, invoiceIds: [paidLater] },
            { ...credited, address: "lama@kredit.test", invoiceIds: [uuidv7()] },
          ],
        }

        const started = yield* reminders.startRun(request)
        assert.deepStrictEqual(yield* reminders.startRun(request), started)
        assert.strictEqual(
          yield* tagOf(reminders.startRun({ ...request, messages: request.messages.slice(1) })),
          "ReminderRunIdInUse",
        )
        assert.deepStrictEqual(yield* scenario.proposed([buyer.partyId]), [
          ["in-progress", 1, "1500200.50"],
        ])

        // Both pay after the review and before the message leaves.
        yield* scenario.pay(buyer.partyId, recent, "200.00")
        yield* scenario.pay(payer.partyId, paidLater, "90.00")
        assert.strictEqual((yield* scenario.pass).ran, 2)
        assert.lengthOf(sent, 1)

        const { message } = sent[0]!
        assert.deepStrictEqual(message.to, [{ address: "keuangan@pembeli.test" }])
        assert.strictEqual(message.subject, "Pengingat pembayaran dari PT Sini")
        assert.include(message.text, "INV-OLD | ")
        assert.include(message.text, "IDR 1.500.000,50")
        assert.notInclude(message.text, "INV-NEW")
        assert.include(message.html, "PT &lt;b&gt;Pembeli&lt;/b&gt;")

        const { messages } = yield* reminders.getRun({ ...clerk, runId })

        const outcome = [buyer, payer, credited].map(({ partyId }) => {
          const row = messages.find((entry) => entry.partyId === partyId)!

          return [row.status, row.reason, row.items.map((item) => [item.amount, item.leftOut])]
        })

        assert.deepStrictEqual(outcome, [
          [
            "accepted",
            null,
            [
              ["1500000.50", null],
              [null, "no-longer-overdue"],
            ],
          ],
          ["skipped", "nothing-left", [[null, "no-longer-overdue"]]],
          ["skipped", "nothing-left", [[null, "no-longer-overdue"]]],
        ])
        assert.deepStrictEqual(
          (yield* reminders.listRuns({ ...clerk, legalEntityId: here })).map((run) => run.counts),
          [
            [
              { status: "accepted", messages: 1 },
              { status: "skipped", messages: 2 },
            ],
          ],
        )

        // One reminder per interval, and the next one is one level higher.
        assert.deepStrictEqual(yield* scenario.proposed([buyer.partyId]), [
          ["recently-reminded", 2, "1500000.50"],
        ])
        day.today = addDays(startDay, 8)
        assert.deepStrictEqual(yield* scenario.proposed([buyer.partyId]), [[null, 2, "1500000.50"]])
      }),
    ),
  { timeout: 120_000 },
)

it.effect.skipIf(databaseUrl === undefined)(
  "checks again before a retry, never repeats an unknown send, and keeps to one legal entity",
  () =>
    withBooks((scenario) =>
      Effect.gen(function* () {
        const { reminders, admin, clerk, here, elsewhere, reply, sent } = scenario
        const buyer = yield* scenario.customer("PT Pembeli", "keuangan@pembeli.test")
        const invoiceId = yield* scenario.invoice(buyer.partyId, "INV-1", 40, "100.00")

        const start = () => {
          const runId = uuidv7()
          const messages = [{ ...buyer, invoiceIds: [invoiceId] }]

          return reminders
            .startRun({ ...clerk, legalEntityId: here, runId, messages })
            .pipe(Effect.as({ ...clerk, runId }))
        }

        const stateOf = (run: Effect.Success<ReturnType<typeof start>>) =>
          reminders
            .getRun(run)
            .pipe(
              Effect.map(({ messages: [row] }) => [row!.status, row!.reason, row!.attemptCount]),
            )

        const hold = {
          ...clerk,
          legalEntityId: here,
          partyId: buyer.partyId,
          invoiceId,
          kind: "disputed" as const,
          until: null,
          reason: "Barang rusak",
        }

        // ---- The customer disputes the invoice while the message waits for its second attempt.
        reply.now = "temporary"
        const disputed = yield* start()
        yield* scenario.pass
        assert.deepStrictEqual(yield* stateOf(disputed), ["queued", null, 1])

        const { holdId } = yield* reminders.hold(hold)
        yield* scenario.makeDue
        yield* scenario.pass
        assert.deepStrictEqual(yield* stateOf(disputed), ["skipped", "nothing-left", 1])
        assert.lengthOf(sent, 1)

        // ---- A new hold replaces the earlier one, and a promise needs its day.
        const { holdId: promised } = yield* reminders.hold({
          ...hold,
          kind: "promised",
          until: addDays(startDay, 3),
        })

        assert.deepStrictEqual(
          (yield* reminders.listHolds({ ...clerk, legalEntityId: here })).map((row) => row.holdId),
          [promised],
        )
        assert.strictEqual(
          yield* tagOf(reminders.hold({ ...hold, kind: "promised" })),
          "SchemaError",
        )
        assert.strictEqual(
          yield* tagOf(reminders.hold({ ...hold, invoiceId: uuidv7() })),
          "ReminderSubjectNotFound",
        )
        assert.strictEqual(
          yield* tagOf(reminders.hold({ ...hold, partyId: uuidv7(), invoiceId: null })),
          "ReminderSubjectNotFound",
        )
        assert.strictEqual(
          yield* tagOf(
            reminders.setPolicy({
              reason: "Agreed with finance",
              ...admin,
              legalEntityId: uuidv7(),
              levelFromDays: [1],
              intervalDays: 7,
            }),
          ),
          "ReminderSubjectNotFound",
        )
        assert.strictEqual(
          yield* tagOf(reminders.releaseHold({ ...clerk, holdId })),
          "ReminderHoldNotFound",
        )

        // ---- A promise that ends by itself.
        scenario.day.today = addDays(startDay, 2)
        assert.deepStrictEqual(yield* scenario.proposed([buyer.partyId]), [
          ["nothing-left", 0, "0.00"],
        ])
        scenario.day.today = addDays(startDay, 3)
        assert.deepStrictEqual(yield* scenario.proposed([buyer.partyId]), [[null, 1, "100.00"]])

        // ---- What nobody started to send can be withdrawn.
        const withdrawn = yield* start()
        yield* reminders.withdrawRun(withdrawn)
        yield* scenario.pass
        assert.deepStrictEqual(yield* stateOf(withdrawn), ["skipped", "withdrawn", 0])

        // ---- It may have arrived, so it counts as sent and is not sent again.
        reply.now = "unknown"
        const unknown = yield* start()
        yield* scenario.pass
        yield* scenario.makeDue
        assert.strictEqual((yield* scenario.pass).ran, 0)
        assert.deepStrictEqual(yield* stateOf(unknown), ["reconciling", "provider-unknown", 1])
        assert.deepStrictEqual(yield* scenario.proposed([buyer.partyId]), [
          ["recently-reminded", 2, "100.00"],
        ])

        // ---- The clerk works for one legal entity, and does not decide its policy.
        const far = yield* scenario.invoice(buyer.partyId, "INV-9", 9, "9.00", elsewhere)
        const farRun = { ...admin, runId: uuidv7() }

        yield* reminders.startRun({
          ...farRun,
          legalEntityId: elsewhere,
          messages: [{ ...buyer, invoiceIds: [far] }],
        })

        const farHold = yield* reminders.hold({
          ...hold,
          ...admin,
          legalEntityId: elsewhere,
          invoiceId: null,
        })

        const policy = { levelFromDays: [60], intervalDays: 14 }

        const refused = yield* Effect.all([
          tagOf(reminders.propose({ ...clerk, legalEntityId: elsewhere })),
          tagOf(reminders.getRun({ ...clerk, runId: farRun.runId })),
          tagOf(reminders.withdrawRun({ ...clerk, runId: farRun.runId })),
          tagOf(reminders.hold({ ...hold, legalEntityId: elsewhere })),
          tagOf(reminders.releaseHold({ ...clerk, holdId: farHold.holdId })),
          tagOf(
            reminders.setPolicy({
              reason: "Agreed with finance",
              ...clerk,
              legalEntityId: here,
              ...policy,
            }),
          ),
        ])

        assert.deepStrictEqual(new Set(refused), new Set(["AuthorizationDenied"]))
        assert.lengthOf(yield* reminders.listHolds({ ...admin, legalEntityId: elsewhere }), 1)

        // ---- A later first level leaves the customer alone.
        yield* reminders.setPolicy({
          reason: "Agreed with finance",
          ...admin,
          legalEntityId: here,
          ...policy,
        })
        assert.deepStrictEqual(yield* reminders.getPolicy({ ...clerk, legalEntityId: here }), {
          legalEntityId: here,
          ...policy,
        })
        assert.deepStrictEqual(yield* scenario.proposed([buyer.partyId]), [
          ["nothing-left", 0, "0.00"],
        ])

        // ---- Why it changed is kept (ADR-0277).
        const kept = yield* Effect.promise(
          () => scenario.client`select legal_entity_id, reason, after ->> 'intervalDays' as days
            from "authorization".rule_changes where rule = 'communication.reminder_policy'`,
        )

        assert.deepStrictEqual(
          [...kept],
          [
            {
              legal_entity_id: here,
              reason: "Agreed with finance",
              days: String(policy.intervalDays),
            },
          ],
        )
      }),
    ),
  { timeout: 120_000 },
)

// ADR-0212
it.effect.skipIf(databaseUrl === undefined)(
  "tells who took a promise to pay that it was not kept, until it is paid or promised again",
  () =>
    withBooks((scenario) =>
      Effect.gen(function* () {
        const { reminders, admin, clerk, here } = scenario
        const promises = yield* PaymentPromiseService
        const situations = yield* SituationsService
        const one = yield* scenario.customer("PT Satu Faktur")
        const all = yield* scenario.customer("PT Semua Faktur")
        const early = yield* scenario.customer("PT Bayar Dulu")
        const promised = yield* scenario.invoice(one.partyId, "INV-1", 10, "100.00")
        yield* scenario.invoice(one.partyId, "INV-2", 10, "70.00")
        yield* scenario.invoice(all.partyId, "INV-3", 5, "40.00")
        yield* scenario.invoice(all.partyId, "INV-4", -3, "50.00")
        // It falls due after the promised day, so nobody promised it.
        yield* scenario.invoice(all.partyId, "INV-5", -4, "60.00")
        yield* scenario.invoice(early.partyId, "INV-6", 5, "30.00")

        const lastDay = addDays(startDay, 3)

        const promise = (partyId: string, invoiceId: string | null, until = lastDay) =>
          reminders.hold({
            ...clerk,
            legalEntityId: here,
            partyId,
            invoiceId,
            kind: "promised",
            until,
            reason: "Telepon",
          })

        const first = yield* promise(one.partyId, promised)
        const second = yield* promise(all.partyId, null)
        yield* promise(early.partyId, null)
        // The money is there, and nobody has applied it yet.
        yield* scenario.settlement.receivePayment({
          ...admin,
          legalEntityId: here,
          partyId: early.partyId,
          paymentDate: startDay,
          amount: "30.00",
          allocations: [],
        })

        const broken = (days: number) =>
          promises
            .listBroken({ ...clerk, legalEntityId: here, asOf: addDays(startDay, days) })
            .pipe(
              Effect.map((rows) =>
                rows
                  .map(({ holdId, openAmount, documents }) => [
                    holdId,
                    openAmount,
                    documents.map(({ number }) => number).toSorted(),
                  ])
                  .toSorted(),
              ),
            )

        const both = [
          [first.holdId, "100.00", ["INV-1"]],
          [second.holdId, "90.00", ["INV-3", "INV-4"]],
        ].toSorted()

        assert.deepStrictEqual(yield* broken(3), [])
        assert.deepStrictEqual(yield* broken(4), both)
        assert.deepStrictEqual(yield* broken(6), both)

        // ---- As situations: for who took the promise, and worse after a week.
        const found = Effect.fnUntraced(function* (days: number) {
          const at = `${addDays(startDay, days)}T10:00:00.000Z`
          yield* situations.detect({ ...admin, legalEntityId: here, at })
          const open = yield* situations.list({ ...admin, status: "open" })

          return open
            .flatMap(({ type, subjectId, severity }) =>
              type === "payment_promise_broken" ? [[subjectId, severity]] : [],
            )
            .toSorted()
        })

        assert.deepStrictEqual(yield* found(3), [])
        assert.deepStrictEqual(
          yield* found(4),
          [first, second].map(({ holdId }) => [holdId, "medium"]).toSorted(),
        )
        assert.strictEqual(
          (yield* situations.listInbox(clerk)).filter(
            ({ situationType }) => situationType === "payment_promise_broken",
          ).length,
          2,
        )

        // One pays, and the other promises another day.
        yield* scenario.pay(one.partyId, promised, "100.00")
        yield* promise(all.partyId, null, addDays(startDay, 10))
        assert.deepStrictEqual(yield* found(5), [])
        assert.strictEqual((yield* found(17))[0]?.[1], "medium")
        assert.strictEqual((yield* found(18))[0]?.[1], "high")

        assert.strictEqual(
          yield* tagOf(
            promises.listBroken({
              ...clerk,
              legalEntityId: scenario.elsewhere,
              asOf: startDay,
            }),
          ),
          "AuthorizationDenied",
        )
      }),
    ),
  { timeout: 120_000 },
)
