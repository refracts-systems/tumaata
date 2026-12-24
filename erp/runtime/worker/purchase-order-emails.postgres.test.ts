import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type { Sql } from "postgres"

import { uuidv7 } from "../../../framework/foundation/mod.ts"
import { AuthService } from "../../../framework/modules/auth/mod.ts"
import { AuthorizationCapabilities } from "../../../framework/modules/authorization/mod.ts"
import { runMigrations } from "../../../framework/platform/mod.ts"
import { accessFixture } from "../../../tests/support/access-fixture.ts"
import { type EmailReplySetting, makeEmailProvider } from "../../../tests/support/email-provider.ts"
import { seedErpFixture, seedLegalEntity } from "../../../tests/support/erp-fixture.ts"
import { erpChainLayers } from "../../../tests/support/erp-layers.ts"
import { partial } from "../../../tests/support/partial.ts"
import { withTemporaryDatabase } from "../../../tests/support/postgres-database.ts"
import { postgresConstraint } from "../../../tests/support/postgres-error.ts"
import { unusedService } from "../../../tests/support/unused-service.ts"
import {
  AccountingCapabilities,
  AccountingService,
  type AccountingServiceContract,
} from "../../modules/accounting/mod.ts"
import {
  CommunicationAttemptLogLive,
  CommunicationCapabilities,
  PurchaseOrderEmailLive,
  PurchaseOrderEmailService,
  PurchaseOrderEmailUnconfirmed,
} from "../../modules/communication/mod.ts"
import { PartyCapabilities, PartyContactService, PartyService } from "../../modules/party/mod.ts"
import { ProcessLive } from "../../modules/process/mod.ts"
import { ProcurementCapabilities, ProcurementService } from "../../modules/procurement/mod.ts"
import { ProductCapabilities, ProductService } from "../../modules/product/mod.ts"
import { TaxCapabilities } from "../../modules/tax/mod.ts"
import { runPurchaseOrderEmailsOnce } from "./purchase-order-emails.ts"

const databaseUrl = process.env["DATABASE_URL"]
const buyer = { userAccountId: "buyer", sessionId: "buyer-session" }
const worker = { userAccountId: "order-worker", sessionId: "order-worker-session" }
const sender = { senderId: "tumaata", address: "erp@example.com" }

const readsEmail = [
  CommunicationCapabilities.communicationRead,
  ProcurementCapabilities.purchaseOrderRead,
  PartyCapabilities.partyRead,
]

const tenantGrants = (tenantId: string) =>
  [
    ...[
      AccountingCapabilities.legalEntityRead,
      ...Object.values(CommunicationCapabilities),
      ...Object.values(PartyCapabilities),
      ...Object.values(ProcurementCapabilities),
      ...Object.values(ProductCapabilities),
      ...Object.values(TaxCapabilities),
    ].map((capability) => [buyer.userAccountId, capability] as const),
    [worker.userAccountId, CommunicationCapabilities.communicationSend] as const,
    [worker.userAccountId, ProcurementCapabilities.purchaseOrderRead] as const,
    ...readsEmail.map((capability) => ["reader", capability] as const),
    ...readsEmail.slice(0, 2).map((capability) => ["without-party", capability] as const),
  ].map(([userAccountId, capability]) => ({ userAccountId, tenantId, capability }))

const emailLayers = (
  client: Sql,
  tenantIds: ReadonlyArray<string>,
  authorization?: Parameters<typeof erpChainLayers>[2],
) => {
  const chain = erpChainLayers(client, tenantIds.flatMap(tenantGrants), authorization)

  const process = ProcessLive.pipe(
    Layer.provide(
      Layer.merge(
        chain,
        Layer.succeed(AccountingService, unusedService<AccountingServiceContract>("accounting")),
      ),
    ),
  )

  const emails = PurchaseOrderEmailLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        chain,
        process,
        Layer.succeed(
          AuthService,
          partial<AuthService>()({
            currentTenantDay: () =>
              Effect.succeed({ date: "2027-01-11", timeZone: "Asia/Jakarta" }),
          }),
        ),
        CommunicationAttemptLogLive.pipe(Layer.provide(chain)),
      ),
    ),
  )

  return Layer.mergeAll(chain, process, emails)
}

/** A supplier with a contact, and an order to them that is still a draft. */
const seedOrder = Effect.fnUntraced(function* (tenantId: string, legalEntityId: string) {
  const party = yield* PartyService
  const contacts = yield* PartyContactService
  const products = yield* ProductService
  const procurement = yield* ProcurementService
  const scope = { principal: buyer, tenantId }

  const vendor = yield* party.create({
    ...scope,
    kind: "organization",
    name: "PT Vendor <b>& Rekan</b>",
  })

  yield* party.assignRole({ ...scope, partyId: vendor.id, role: "supplier" })

  const relationship = yield* party.createRelationship({
    ...scope,
    partyId: vendor.id,
    legalEntityId,
    kind: "supplier",
  })

  const supplier = yield* procurement.createSupplierAccount({
    ...scope,
    supplierRelationshipId: relationship.id,
  })

  const contact = yield* contacts.addContact({
    ...scope,
    partyId: vendor.id,
    name: "Bagian Pesanan",
    email: "pesanan@example.com",
  })

  const flour = yield* products.createProduct({
    ...scope,
    code: "FLOUR",
    name: "Tepung",
    type: "stockable",
    unitOfMeasure: "KG",
  })

  const { id: purchaseOrderId } = yield* procurement.createPurchaseOrder({
    ...scope,
    supplierAccountId: supplier.id,
    currency: "IDR",
    lines: [{ itemId: flour.id, quantity: "1500", unitPrice: "12500.5" }],
  })

  return { vendorId: vendor.id, contactId: contact.id, purchaseOrderId }
})

const makeScenario = (client: Sql) =>
  Effect.gen(function* () {
    yield* runMigrations(client)
    const { tenantId, legalEntityId } = yield* seedErpFixture(client)
    const { tenantId: otherTenantId } = yield* seedErpFixture(client)
    const reply: EmailReplySetting = { now: "accepted" }
    const provider = makeEmailProvider(reply)
    const layers = Layer.merge(emailLayers(client, [tenantId, otherTenantId]), provider.layer)
    const run = (query: string) => Effect.promise(async () => await client.unsafe(query))

    return yield* Effect.gen(function* () {
      const emails = yield* PurchaseOrderEmailService
      const procurement = yield* ProcurementService
      const order = yield* seedOrder(tenantId, legalEntityId)
      const { purchaseOrderId, contactId } = order
      const scope = { principal: buyer, tenantId, purchaseOrderId }
      const services = yield* Effect.context<Layer.Success<typeof layers>>()

      return {
        ...order,
        otherTenantId,
        client,
        run,
        reply,
        scope,
        emails,
        sent: provider.sent,
        confirm: procurement.confirmPurchaseOrder({ ...scope, idempotencyKey: "confirm" }),
        cancel: procurement.cancelPurchaseOrder(scope),
        preview: emails.preview({ ...scope, contactId }),
        list: emails.list(scope),
        /** Reviews and then sends, as a person does. */
        send: (
          emailId: string,
          resend?: NonNullable<Parameters<PurchaseOrderEmailService["send"]>[0]["resend"]>,
        ) =>
          Effect.gen(function* () {
            const { contentHash } = yield* emails.preview({ ...scope, contactId })

            const request = {
              ...scope,
              contactId,
              emailId,
              previewedContentHash: contentHash,
            }

            return yield* emails.send(resend === undefined ? request : { ...request, resend })
          }),
        pass: runPurchaseOrderEmailsOnce({
          principal: worker,
          tenantId,
          workerId: "order-test",
          sender,
        }).pipe(Effect.provideContext(services)),
        /** Brings the next attempt forward, as the passing of its backoff would. */
        makeDue: run(`
          update process.jobs set scheduled_at = now() - interval '1 minute'
          where job_type = 'communication.purchase_order.send' and status = 'pending'`),
        count: (table: string) =>
          run(`select count(*)::int as count from ${table}`).pipe(
            Effect.map(([row]) => row!["count"]),
          ),
      }
    }).pipe(Effect.provide(layers))
  })

type Scenario = Effect.Success<ReturnType<typeof makeScenario>>

const withScenario = <A, E>(use: (scenario: Scenario) => Effect.Effect<A, E>) =>
  withTemporaryDatabase(databaseUrl!, (client) => Effect.flatMap(makeScenario(client), use))

const tagOf = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
  Effect.flip(effect).pipe(Effect.map(({ _tag }) => _tag))

it.effect.skipIf(databaseUrl === undefined)(
  "previews without storing, and sends exactly what was reviewed, once",
  () =>
    withScenario((scenario) =>
      Effect.gen(function* () {
        const { emails, scope, contactId, sent } = scenario

        assert.strictEqual(yield* tagOf(scenario.preview), "PurchaseOrderNotSendable")
        const { number } = yield* scenario.confirm
        const reviewed = yield* scenario.preview

        assert.deepStrictEqual(yield* scenario.preview, reviewed)
        assert.strictEqual(reviewed.to, "pesanan@example.com")
        assert.strictEqual(reviewed.subject, `Pesanan pembelian ${number} dari Fixture Trading`)
        assert.include(reviewed.text, "FLOUR Tepung | 1.500 KG | IDR 12.500,50 | IDR 18.750.750,00")
        assert.include(reviewed.html, "PT Vendor &lt;b&gt;&amp; Rekan&lt;/b&gt;")
        assert.notInclude(reviewed.html, "<b>")
        assert.deepStrictEqual(yield* scenario.list, [])

        const emailId = uuidv7()

        const send = emails.send({
          ...scope,
          contactId,
          emailId,
          previewedContentHash: reviewed.contentHash,
        })

        // The same request twice at the same moment, and once more later, is one e-mail.
        const together = yield* Effect.all([send, send], { concurrency: "unbounded" })
        assert.deepStrictEqual(
          together.map(({ status }) => status),
          ["queued", "queued"],
        )
        assert.strictEqual((yield* send).status, "queued")
        assert.strictEqual(yield* scenario.count("process.jobs"), 1)
        assert.strictEqual(yield* scenario.count("communication.purchase_order_messages"), 1)
        assert.strictEqual(yield* tagOf(scenario.send(uuidv7())), "PurchaseOrderEmailInProgress")

        assert.strictEqual((yield* scenario.pass).ran, 1)
        assert.strictEqual((yield* scenario.pass).ran, 0)
        assert.lengthOf(sent, 1)

        const { message } = sent[0]!
        assert.deepStrictEqual(
          [message.to, message.subject, message.html, message.text],
          [[{ address: reviewed.to }], reviewed.subject, reviewed.html, reviewed.text],
        )

        const [stored] = yield* scenario.list
        assert.deepStrictEqual(
          [stored?.status, stored?.requestedBy, stored?.attempts.map(({ status }) => status)],
          ["accepted", buyer.userAccountId, ["accepted"]],
        )

        // Once it was accepted, a person may send the order again under a new id.
        assert.strictEqual((yield* scenario.send(uuidv7())).status, "queued")
        assert.strictEqual(
          yield* tagOf(
            emails.send({
              ...scope,
              contactId: uuidv7(),
              emailId,
              previewedContentHash: reviewed.contentHash,
            }),
          ),
          "PurchaseOrderEmailIdInUse",
        )
      }),
    ),
  { timeout: 120_000 },
)

it.effect.skipIf(databaseUrl === undefined)(
  "refuses what changed after the review, and an order or contact that cannot be written to",
  () =>
    withScenario((scenario) =>
      Effect.gen(function* () {
        const { emails, scope, contactId, purchaseOrderId, run } = scenario
        yield* scenario.confirm
        const { contentHash } = yield* scenario.preview

        const send = emails.send({
          ...scope,
          contactId,
          emailId: uuidv7(),
          previewedContentHash: contentHash,
        })

        yield* run("update party.party_contacts set email = 'baru@example.com'")
        assert.strictEqual(yield* tagOf(send), "PurchaseOrderEmailChanged")
        yield* run("update party.party_contacts set email = null")
        assert.strictEqual(yield* tagOf(scenario.preview), "SupplierContactUnavailable")
        assert.strictEqual(
          yield* tagOf(emails.preview({ ...scope, contactId: uuidv7() })),
          "SupplierContactUnavailable",
        )

        // An order confirmed before snapshots were kept is refused, and no copy of it is recorded.
        yield* run(`
          alter table procurement.purchase_orders disable trigger user;
          update procurement.purchase_orders set issued_snapshot = null
          where id = '${purchaseOrderId}';
          alter table procurement.purchase_orders enable trigger user`)
        assert.strictEqual(yield* tagOf(scenario.preview), "PurchaseOrderNotSendable")
        assert.strictEqual(yield* scenario.count("procurement.purchase_order_unofficial_prints"), 0)
        assert.strictEqual(yield* scenario.count("communication.purchase_order_messages"), 0)
        assert.strictEqual(yield* scenario.count("process.jobs"), 0)

        const asPerson = (userAccountId: string) => ({
          ...scope,
          principal: { userAccountId, sessionId: "person-session" },
        })

        assert.deepStrictEqual(yield* emails.list(asPerson("reader")), [])
        assert.strictEqual(
          yield* tagOf(emails.list(asPerson("without-party"))),
          "AuthorizationDenied",
        )
        assert.strictEqual(
          yield* tagOf(
            emails.send({
              ...asPerson("reader"),
              contactId,
              emailId: uuidv7(),
              previewedContentHash: contentHash,
            }),
          ),
          "AuthorizationDenied",
        )
      }),
    ),
  { timeout: 120_000 },
)

it.effect.skipIf(databaseUrl === undefined)(
  "an order of another tenant does not exist, whatever the caller may do in their own",
  () =>
    withScenario((scenario) =>
      Effect.gen(function* () {
        const { emails, contactId } = scenario
        yield* scenario.confirm
        const { contentHash } = yield* scenario.preview
        const foreign = { ...scenario.scope, tenantId: scenario.otherTenantId }

        assert.deepStrictEqual(
          [
            yield* tagOf(emails.preview({ ...foreign, contactId })),
            yield* tagOf(emails.list(foreign)),
            yield* tagOf(
              emails.send({
                ...foreign,
                contactId,
                emailId: uuidv7(),
                previewedContentHash: contentHash,
              }),
            ),
          ],
          Array(3).fill("PurchaseOrderNotFound"),
        )
        assert.strictEqual(yield* scenario.count("communication.purchase_order_messages"), 0)
      }),
    ),
  { timeout: 120_000 },
)

it.effect.skipIf(databaseUrl === undefined)(
  "tries again after a temporary failure, but never sends an order cancelled meanwhile",
  () =>
    withScenario((scenario) =>
      Effect.gen(function* () {
        yield* scenario.confirm
        yield* scenario.send(uuidv7())
        scenario.reply.now = "temporary"
        yield* scenario.pass
        assert.strictEqual((yield* scenario.list)[0]?.status, "queued")

        yield* scenario.cancel
        scenario.reply.now = "accepted"
        yield* scenario.makeDue
        yield* scenario.pass

        const [email] = yield* scenario.list
        assert.lengthOf(scenario.sent, 1)
        assert.deepStrictEqual(
          [email?.status, email?.reason, email?.attempts.length],
          ["failed", "order-not-confirmed", 1],
        )
        assert.strictEqual(yield* tagOf(scenario.preview), "PurchaseOrderNotSendable")
      }),
    ),
  { timeout: 120_000 },
)

it.effect.skipIf(databaseUrl === undefined)(
  "sends an unconfirmed e-mail again only when a person names it and says why",
  () =>
    withScenario((scenario) =>
      Effect.gen(function* () {
        yield* scenario.confirm
        const [first, second] = [uuidv7(), uuidv7()]
        yield* scenario.send(first)
        scenario.reply.now = "unknown"
        yield* scenario.pass
        yield* scenario.makeDue
        assert.strictEqual((yield* scenario.pass).ran, 0)
        assert.strictEqual((yield* scenario.list)[0]?.status, "reconciling")

        assert.deepStrictEqual(
          yield* Effect.flip(scenario.send(second)),
          new PurchaseOrderEmailUnconfirmed({
            purchaseOrderId: scenario.purchaseOrderId,
            emailId: first,
          }),
        )
        const resend = { emailId: first, reason: "Pemasok bilang belum menerima" }
        assert.strictEqual(
          yield* tagOf(scenario.send(second, { ...resend, emailId: uuidv7() })),
          "PurchaseOrderEmailUnconfirmed",
        )
        assert.strictEqual(yield* scenario.count("communication.purchase_order_messages"), 1)

        scenario.reply.now = "accepted"
        assert.deepStrictEqual((yield* scenario.send(second, resend)).resend, resend)
        yield* scenario.pass
        assert.deepStrictEqual(
          (yield* scenario.list).map(({ status }) => status),
          ["reconciling", "accepted"],
        )

        // The first one is dealt with, so it neither blocks a new e-mail nor is repeated twice.
        assert.strictEqual(yield* tagOf(scenario.send(uuidv7(), resend)), "CommunicationNotFound")
        assert.strictEqual((yield* scenario.send(uuidv7())).status, "queued")
      }),
    ),
  { timeout: 120_000 },
)

it.effect.skipIf(databaseUrl === undefined)(
  "the database keeps a stored e-mail as it was reviewed",
  () =>
    withScenario((scenario) =>
      Effect.gen(function* () {
        yield* scenario.confirm
        yield* scenario.send(uuidv7())
        yield* scenario.pass

        const refused = (statement: string) =>
          Effect.tryPromise({
            try: async () => await scenario.client.unsafe(statement),
            catch: (cause) => cause,
          }).pipe(Effect.flip, Effect.map(postgresConstraint))

        const table = "communication.purchase_order_messages"
        assert.deepStrictEqual(
          yield* Effect.forEach(
            [
              `update ${table} set recipient_address = 'lain@example.com'`,
              `update ${table} set resend_of = id, resend_reason = 'x'`,
              `update ${table} set status = 'queued'`,
              `delete from ${table}`,
              `truncate ${table}`,
            ],
            refused,
          ),
          [
            "purchase_order_messages_identity",
            "purchase_order_messages_identity",
            "purchase_order_messages_transition",
            "purchase_order_messages_immutable",
            "purchase_order_messages_immutable",
          ],
        )
      }),
    ),
  { timeout: 120_000 },
)

// ADR-0187: the order decides the legal entity, whatever the caller asks for.
it.effect.skipIf(databaseUrl === undefined)(
  "a person limited to another legal entity neither previews nor sends an order",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, roles, tenantId, people, allow, as } = yield* accessFixture(client, [
          "admin",
          "here",
          "elsewhere",
        ])

        const { legalEntityId } = yield* Effect.promise(() =>
          seedLegalEntity(client, tenantId, "PT Contoh"),
        )

        const other = yield* Effect.promise(() => seedLegalEntity(client, tenantId, "PT Lain"))

        yield* allow(people.admin, [
          AuthorizationCapabilities.roleConfigure,
          AuthorizationCapabilities.roleAssign,
          ProcurementCapabilities.purchaseOrderRead,
        ])

        // The buyer's fixed grants make the order; the stored grants decide who may write it.
        const { purchaseOrderId, contactId } = yield* Effect.gen(function* () {
          const order = yield* seedOrder(tenantId, legalEntityId)

          yield* (yield* ProcurementService).confirmPurchaseOrder({
            principal: buyer,
            tenantId,
            purchaseOrderId: order.purchaseOrderId,
            idempotencyKey: "confirm",
          })

          return order
        }).pipe(Effect.provide(emailLayers(client, [tenantId])))

        const role = yield* roles.create({
          ...as(people.admin),
          name: "Pembelian",
          capabilities: [ProcurementCapabilities.purchaseOrderRead],
        })

        for (const [person, entity] of [
          [people.here, legalEntityId],
          [people.elsewhere, other.legalEntityId],
        ] as const) {
          yield* allow(person, [
            CommunicationCapabilities.communicationRead,
            CommunicationCapabilities.communicationSend,
            PartyCapabilities.partyRead,
            PartyCapabilities.partyRelationshipRead,
            ProductCapabilities.productRead,
            TaxCapabilities.taxCodeRead,
          ])
          yield* roles.grant({
            ...as(people.admin),
            roleId: role.id,
            userAccountId: person,
            legalEntityId: entity,
            reason: "Jabatan",
          })
        }

        yield* Effect.gen(function* () {
          const emails = yield* PurchaseOrderEmailService

          const review = (person: string) =>
            emails.preview({ ...as(person), purchaseOrderId, contactId })

          const list = (person: string) => emails.list({ ...as(person), purchaseOrderId })
          const { contentHash } = yield* review(people.here)

          const send = (person: string, emailId: string) =>
            emails.send({
              ...as(person),
              purchaseOrderId,
              contactId,
              emailId,
              previewedContentHash: contentHash,
            })

          const emailId = uuidv7()
          yield* send(people.here, emailId)
          assert.lengthOf(yield* list(people.here), 1)

          const refusals = [
            yield* Effect.flip(review(people.elsewhere)),
            yield* Effect.flip(list(people.elsewhere)),
            // Also when the id is one that is already in use.
            yield* Effect.flip(send(people.elsewhere, emailId)),
            yield* Effect.flip(send(people.elsewhere, uuidv7())),
          ]

          assert.deepStrictEqual(
            refusals.map(({ _tag }) => _tag),
            Array(4).fill("AuthorizationDenied"),
          )
        }).pipe(Effect.provide(emailLayers(client, [tenantId], authorization)))
      }),
    ),
  { timeout: 120_000 },
)
