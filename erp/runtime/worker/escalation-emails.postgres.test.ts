import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Result from "effect/Result"
import type { Sql } from "postgres"

import { uuidv7 } from "../../../framework/foundation/mod.ts"
import {
  IdentityEventPublisherLive,
  IdentityLive,
} from "../../../framework/modules/identity/mod.ts"
import { EventDeliveryLive } from "../../../framework/modules/messaging/mod.ts"
import { AuthorizationCapabilities } from "../../../framework/modules/authorization/mod.ts"
import { makeEmailProvider, type EmailReplySetting } from "../../../tests/support/email-provider.ts"
import { accessFixture } from "../../../tests/support/access-fixture.ts"
import { seedErpFixture, seedLegalEntity } from "../../../tests/support/erp-fixture.ts"
import { partial } from "../../../tests/support/partial.ts"
import { erpChainLayers } from "../../../tests/support/erp-layers.ts"
import { withTemporaryDatabase } from "../../../tests/support/postgres-database.ts"
import { postgresConstraint } from "../../../tests/support/postgres-error.ts"
import {
  ApplicationDeliveryService,
  type ApplicationDeliveryServiceContract,
} from "../../../framework/modules/integrations/mod.ts"
import { unusedService } from "../../../tests/support/unused-service.ts"
import { AccountingService, type AccountingServiceContract } from "../../modules/accounting/mod.ts"
import {
  CommunicationAttemptLogLive,
  CommunicationCapabilities,
  EmailPreferenceLive,
  EmailPreferenceService,
  EscalationEmailLive,
  EscalationEmailService,
} from "../../modules/communication/mod.ts"
import {
  ProcessCommunicationJobTypes,
  ProcessLive,
  ProcessService,
} from "../../modules/process/mod.ts"
import { SituationsCapabilities, SituationsService } from "../../modules/situations/mod.ts"
import { IdentityAccountAuthorizerLive } from "../adapters/identity-account-authorizer.ts"
import { runEscalationEmailsOnce } from "./escalation-emails.ts"
import { prepareEventDelivery, runEventDeliveryOnce } from "./event-delivery.ts"

const databaseUrl = process.env["DATABASE_URL"]
const worker = { userAccountId: "escalation-worker", sessionId: "escalation-worker-session" }
const sender = { senderId: "tumaata", address: "erp@example.com" }

const rows = <Row extends object>(query: PromiseLike<ReadonlyArray<Row>>) =>
  Effect.promise(async () => await query)

const addAccount = (client: Sql, email: string, disabled = false) =>
  rows(client<{ id: string }[]>`
    insert into identity.user_accounts (email, status, disabled_at)
    values (${email}, ${disabled ? "disabled" : "active"}, case when ${disabled} then now() end)
    returning id
  `).pipe(Effect.map(([account]) => account!.id))

/** A tenant with one flow owner who has an address, and a provider that replies as told. */
const withScenario = <A, E>(
  use: (scenario: Effect.Success<ReturnType<typeof makeScenario>>) => Effect.Effect<A, E>,
) =>
  withTemporaryDatabase(databaseUrl!, (client) =>
    Effect.gen(function* () {
      return yield* use(yield* makeScenario(client))
    }),
  )

/** The escalation e-mails and the jobs they run as, over the module layers of a test. */
const emailLayers = (chain: ReturnType<typeof erpChainLayers>) => {
  const accounting = Layer.succeed(
    AccountingService,
    unusedService<AccountingServiceContract>("accounting"),
  )

  const process = ProcessLive.pipe(Layer.provide(Layer.merge(chain, accounting)))

  const identity = IdentityLive.pipe(
    Layer.provide(
      Layer.mergeAll(chain, IdentityAccountAuthorizerLive, IdentityEventPublisherLive).pipe(
        Layer.provideMerge(chain),
      ),
    ),
  )

  const attempts = CommunicationAttemptLogLive.pipe(Layer.provide(chain))

  const emails = EscalationEmailLive.pipe(
    Layer.provide(Layer.mergeAll(chain, process, identity, attempts)),
  )

  const applications = Layer.succeed(
    ApplicationDeliveryService,
    unusedService<ApplicationDeliveryServiceContract>("application deliveries"),
  )

  const preferences = EmailPreferenceLive.pipe(Layer.provide(chain))

  return { process, emails: Layer.mergeAll(emails, preferences, applications) }
}

const makeScenario = (client: Sql) =>
  Effect.gen(function* () {
    const { tenantId, legalEntityId } = yield* seedErpFixture(client)

    const people = {
      owner: yield* addAccount(client, "owner@example.com"),
      disabled: yield* addAccount(client, "disabled@example.com", true),
      unreachable: yield* addAccount(client, "no-mailbox"),
      supervisor: yield* addAccount(client, "supervisor@example.com"),
      withoutAccount: "imported-user",
      sender: "sends-only",
      reader: "reads-only",
    }

    const grant = (userAccountId: string, capability: string) => ({
      userAccountId,
      tenantId,
      capability,
    })

    const chain = erpChainLayers(client, [
      grant(worker.userAccountId, SituationsCapabilities.situationDetect),
      grant(worker.userAccountId, SituationsCapabilities.situationRead),
      grant(worker.userAccountId, CommunicationCapabilities.communicationSend),
      grant(worker.userAccountId, CommunicationCapabilities.communicationRead),
      grant(worker.userAccountId, CommunicationCapabilities.emailRequirementConfigure),
      grant(people.owner, SituationsCapabilities.flowOwn),
      grant(people.disabled, SituationsCapabilities.flowOwn),
      grant(people.unreachable, SituationsCapabilities.flowOwn),
      grant(people.withoutAccount, SituationsCapabilities.flowOwn),
      grant(people.supervisor, SituationsCapabilities.flowSupervise),
      grant(people.supervisor, CommunicationCapabilities.communicationRead),
      grant(people.supervisor, SituationsCapabilities.situationRead),
      grant(people.sender, CommunicationCapabilities.communicationSend),
      grant(people.reader, CommunicationCapabilities.communicationRead),
    ])

    const { process, emails } = emailLayers(chain)
    const reply: EmailReplySetting = { now: "accepted" }
    const provider = makeEmailProvider(reply)
    const delivery = EventDeliveryLive.pipe(Layer.provide(chain))
    const runtime = Layer.mergeAll(chain, process, emails, delivery, provider.layer)

    yield* prepareEventDelivery().pipe(Effect.provide(runtime))

    /** The event worker's pass, without waiting for the next tick to fall due. */
    const deliver = Effect.suspend(() =>
      rows(client`select pgque.force_next_tick('tumaata_events')`),
    ).pipe(Effect.andThen(runEventDeliveryOnce()), Effect.provide(runtime))

    const [situation] = yield* rows(client<{ id: string }[]>`
      insert into situations.situations
        (tenant_id, legal_entity_id, type, flow, subject_type, subject_id, severity, escalation_due_at)
      values (${tenantId}, ${legalEntityId}, 'receivable_overdue', 'order_to_cash', 'billing.customer_invoice', ${uuidv7()},
        'high', now() - interval '10 days')
      returning id
    `)

    const situationId = situation!.id
    const scope = { principal: worker, tenantId }

    return {
      client,
      people,
      reply,
      sent: provider.sent,
      scope,
      situationId,
      runtime,
      escalate: (level: number, at?: Date) =>
        Effect.gen(function* () {
          const situations = yield* SituationsService
          const step = { ...scope, situationId, level }

          return yield* situations.advanceSituation(
            at === undefined ? step : { ...step, at: at.toISOString() },
          )
        }).pipe(Effect.provide(runtime)),
      deliver,
      pass: deliver.pipe(
        Effect.andThen(runEscalationEmailsOnce({ ...scope, workerId: "escalation-test", sender })),
        Effect.provide(runtime),
      ),
      list: Effect.gen(function* () {
        return (yield* (yield* EscalationEmailService).list({ ...scope, situationId })).emails
      }).pipe(Effect.provide(runtime)),
      /** Brings the next attempt forward, as the passing of its backoff would. */
      makeDue: () =>
        rows(client`
        update process.jobs set scheduled_at = now() - interval '1 minute'
        where job_type = 'communication.escalation.send' and status = 'pending' returning id
      `),
    }
  })

it.effect.skipIf(databaseUrl === undefined)(
  "sends one message per recipient and level once, and shows who was skipped",
  () =>
    withScenario((scenario) =>
      Effect.gen(function* () {
        const { people, sent } = scenario

        // The sweep and the consumer each run twice.
        assert.isTrue((yield* scenario.escalate(0)).escalated)
        assert.isFalse((yield* scenario.escalate(0)).escalated)
        yield* scenario.pass
        yield* scenario.pass

        // The event is delivered again, as an at-least-once consumer must expect.
        yield* rows(scenario.client`
          select pgque.send('tumaata_events', event_type || '@' || event_version,
            jsonb_build_object('tenantId', tenant_id, 'eventId', id))
          from messaging.event_outbox where event_type = 'situations.situation.escalated'
        `)
        assert.strictEqual((yield* scenario.pass).ran, 0)

        assert.deepStrictEqual(
          sent.map((submission) => submission.message.to),
          [[{ address: "owner@example.com" }]],
        )
        assert.strictEqual(
          sent[0]!.message.subject,
          "Situasi belum ditangani: Faktur lewat jatuh tempo",
        )

        const first = yield* scenario.list

        assert.deepStrictEqual(
          Object.fromEntries(
            first.map((email) => [email.recipientId, [email.status, email.reason]]),
          ),
          {
            [people.owner]: ["accepted", null],
            [people.disabled]: ["skipped", "account-disabled"],
            [people.unreachable]: ["skipped", "address-invalid"],
            [people.withoutAccount]: ["skipped", "no-account"],
          },
        )

        // The next level is another message, to the supervisor only.
        assert.isTrue((yield* scenario.escalate(1)).escalated)
        yield* scenario.pass

        assert.deepStrictEqual(
          sent.slice(1).map((submission) => submission.message.to),
          [[{ address: "supervisor@example.com" }]],
        )
      }),
    ),
  60_000,
)

// ADR-0201 decision 6.
it.effect.skipIf(databaseUrl === undefined)(
  "leaves out who turned the e-mail off, unless the tenant requires it for that severity",
  () =>
    withScenario((scenario) =>
      Effect.gen(function* () {
        const { people, sent, scope } = scenario

        const own = (userAccountId: string) => ({
          ...scope,
          principal: { userAccountId, sessionId: "own-session" },
          kind: "situation_escalation" as const,
        })

        const preferences = yield* EmailPreferenceService
        const required = { kind: "situation_escalation" as const, requiredFrom: "high" as const }

        assert.deepStrictEqual(yield* preferences.listMine(own(people.owner)), [
          { kind: "situation_escalation", wanted: true, requiredFrom: null },
        ])
        yield* preferences.setMine({ ...own(people.owner), wanted: false })
        yield* preferences.setMine({ ...own(people.supervisor), wanted: false })
        assert.strictEqual(
          (yield* Effect.flip(preferences.listMine(own("stranger"))))._tag,
          "TenantMembershipNotFound",
        )
        // One user cannot decide for the others.
        assert.strictEqual(
          (yield* Effect.flip(preferences.setRequirement({ ...own(people.owner), ...required })))
            ._tag,
          "AuthorizationDenied",
        )

        yield* scenario.escalate(0)
        yield* scenario.pass
        assert.strictEqual(sent.length, 0)

        const skipped = (yield* scenario.list).find((email) => email.recipientId === people.owner)
        assert.deepStrictEqual([skipped?.status, skipped?.reason], ["skipped", "turned-off"])

        // The situation is of high severity, so the requirement wins, and the setting says so.
        yield* preferences.setRequirement({ ...scope, ...required })
        yield* scenario.escalate(1)
        yield* scenario.pass
        assert.deepStrictEqual(
          sent.map((submission) => submission.message.to),
          [[{ address: "supervisor@example.com" }]],
        )
        assert.deepStrictEqual(yield* preferences.listMine(own(people.supervisor)), [
          { kind: "situation_escalation", wanted: false, requiredFrom: "high" },
        ])
      }).pipe(Effect.provide(scenario.runtime)),
    ),
  60_000,
)

// ADR-0187 decision 10.
it.effect.skipIf(databaseUrl === undefined)(
  "writes to the people who hold the capability in the legal entity of the situation",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, roles, tenantId, people, allow, as } = yield* accessFixture(client, [
          "admin",
          "everywhere",
          "here",
          "elsewhere",
        ])

        yield* allow(people.admin, [
          AuthorizationCapabilities.roleConfigure,
          AuthorizationCapabilities.roleAssign,
          SituationsCapabilities.situationDetect,
        ])
        yield* allow(people.everywhere, [SituationsCapabilities.flowOwn])

        const admin = as(people.admin)

        const role = yield* roles.create({
          ...admin,
          name: "Pemilik alur",
          capabilities: [SituationsCapabilities.flowOwn],
        })

        const entityOf = Effect.fnUntraced(function* (userAccountId: string, name: string) {
          const { legalEntityId } = yield* Effect.promise(() =>
            seedLegalEntity(client, tenantId, name),
          )

          yield* roles.grant({
            ...admin,
            roleId: role.id,
            userAccountId,
            legalEntityId,
            reason: "Jabatan",
          })

          return legalEntityId
        })

        const here = yield* entityOf(people.here, "PT Sini")
        yield* entityOf(people.elsewhere, "PT Sana")

        const [situation] = yield* rows(client<{ id: string }[]>`
          insert into situations.situations
            (tenant_id, legal_entity_id, type, flow, subject_type, subject_id, severity, escalation_due_at)
          values (${tenantId}, ${here}, 'receivable_overdue', 'order_to_cash', 'billing.customer_invoice', ${uuidv7()},
            'high', now() - interval '10 days')
          returning id
        `)

        const situationId = situation!.id

        yield* Effect.gen(function* () {
          const emails = yield* EscalationEmailService
          const situations = yield* SituationsService
          yield* situations.advanceSituation({ ...admin, situationId, level: 0 })

          const [stored] = yield* rows(client<
            { id: string; payload: { legalEntityId?: string } }[]
          >`
            select id, payload from messaging.event_outbox
            where event_type = 'situations.situation.escalated'
          `)

          assert.strictEqual(stored!.payload.legalEntityId, here)

          // Messages stay, so each call gives everybody written to so far.
          const recipientsAfter = Effect.fnUntraced(function* (payload: {
            readonly legalEntityId?: string
          }) {
            yield* emails.queue(
              partial<Parameters<typeof emails.queue>[0]>()({
                eventId: stored!.id,
                tenantId,
                occurredAt: "2026-12-24T00:00:00.000Z",
                payload,
              }),
            )

            const found = yield* rows(client<{ recipient_id: string }[]>`
              select recipient_id from communication.escalation_messages
            `)

            return found.map((row) => row.recipient_id).toSorted()
          })

          // An event committed before events carried the entity.
          const { legalEntityId: _legalEntityId, ...earlier } = stored!.payload
          assert.deepStrictEqual(yield* recipientsAfter(earlier), [people.everywhere])

          assert.deepStrictEqual(
            yield* recipientsAfter(stored!.payload),
            [people.everywhere, people.here].toSorted(),
          )
        }).pipe(
          Effect.provide(
            Effect.sync(() => erpChainLayers(client, [], authorization)).pipe(
              Effect.map((chain) => Layer.merge(chain, emailLayers(chain).emails)),
              Layer.unwrap,
            ),
          ),
        )
      }),
    ),
  60_000,
)

it.effect.skipIf(databaseUrl === undefined)(
  "keeps the escalation when the provider fails and retries at most five times",
  () =>
    withScenario((scenario) =>
      Effect.gen(function* () {
        scenario.reply.now = "temporary"
        yield* scenario.escalate(0)
        yield* scenario.pass

        const [situation] = yield* rows(scenario.client<{ escalation_level: number }[]>`
          select escalation_level from situations.situations
        `)

        assert.strictEqual(situation!.escalation_level, 1)

        const owned = scenario.list.pipe(
          Effect.map((emails) =>
            emails.find((email) => email.recipientId === scenario.people.owner)!,
          ),
        )

        const waiting = yield* owned
        assert.strictEqual(waiting.status, "queued")
        assert.deepStrictEqual(
          waiting.attempts.map((attempt) => [attempt.status, attempt.failureCode]),
          [["failed", "temporary"]],
        )

        // The backoff holds the second attempt until it is due.
        yield* scenario.pass
        assert.strictEqual(scenario.sent.length, 1)

        for (let attempt = 2; attempt <= 5; attempt += 1) {
          assert.strictEqual((yield* scenario.makeDue()).length, 1)
          yield* scenario.pass
          assert.strictEqual(scenario.sent.length, attempt)
        }

        assert.strictEqual((yield* scenario.makeDue()).length, 0)

        const exhausted = yield* owned
        assert.deepStrictEqual(
          [exhausted.status, exhausted.reason, exhausted.attempts.length],
          ["failed", "attempts-exhausted", 5],
        )

        // Every attempt is the same message under its own identity.
        assert.strictEqual(new Set(scenario.sent.map((email) => email.message.text)).size, 1)
        assert.strictEqual(new Set(scenario.sent.map((email) => email.attemptId)).size, 5)
      }),
    ),
  60_000,
)

it.effect.skipIf(databaseUrl === undefined)(
  "recovers on a later attempt, and never resends a refused or unconfirmed message",
  () =>
    Effect.forEach(
      [
        { reply: "permanent", status: "failed", reason: "permanent" },
        { reply: "unknown", status: "reconciling", reason: "provider-unknown" },
        { reply: "mismatched", status: "reconciling", reason: "provider-unknown" },
        { reply: "temporary", status: "accepted", reason: null },
      ] as const,
      (expected) =>
        withScenario((scenario) =>
          Effect.gen(function* () {
            scenario.reply.now = expected.reply
            yield* scenario.escalate(0)
            yield* scenario.pass
            scenario.reply.now = "accepted"
            yield* scenario.makeDue()
            yield* scenario.pass

            const email = (yield* scenario.list).find(
              (found) => found.recipientId === scenario.people.owner,
            )!

            assert.deepStrictEqual([email.status, email.reason], [expected.status, expected.reason])
            assert.strictEqual(scenario.sent.length, expected.reply === "temporary" ? 2 : 1)
          }),
        ),
      { discard: true },
    ),
  120_000,
)

it.effect.skipIf(databaseUrl === undefined)(
  "sends nothing a day after the escalation",
  () =>
    withScenario((scenario) =>
      Effect.gen(function* () {
        yield* scenario.escalate(0, new Date(Date.now() - 25 * 60 * 60 * 1_000))
        yield* scenario.pass

        const email = (yield* scenario.list).find(
          (found) => found.recipientId === scenario.people.owner,
        )!

        assert.strictEqual(scenario.sent.length, 0)
        assert.deepStrictEqual([email.status, email.reason], ["failed", "deadline-passed"])
      }),
    ),
  60_000,
)

it.effect.skipIf(databaseUrl === undefined)(
  "treats the attempt of a lost worker as unknown and refuses its late outcome",
  () =>
    withScenario((scenario) =>
      Effect.gen(function* () {
        yield* scenario.escalate(0)

        const emails = yield* EscalationEmailService
        const process = yield* ProcessService

        yield* scenario.deliver

        const job = (yield* process.claimJob({
          tenantId: scenario.scope.tenantId,
          workerId: "lost-worker",
          jobType: ProcessCommunicationJobTypes.escalationSend,
        }))!

        const lease = {
          ...scenario.scope,
          workerId: "lost-worker",
          jobId: job.jobId,
          leaseToken: job.leaseToken!,
          leaseGeneration: job.leaseGeneration,
        }

        const submission = (yield* emails.start({ ...lease, sender }))!

        yield* rows(scenario.client`
          update process.jobs set lease_until = now() - interval '1 minute'
          where id = ${job.jobId} returning id
        `)
        yield* scenario.pass

        const late = yield* emails
          .finish({
            ...lease,
            attemptId: submission.attemptId,
            outcome: { kind: "accepted", providerId: "fake", providerMessageId: null },
          })
          .pipe(Effect.flip)

        assert.strictEqual(late._tag, "ProcessJobLeaseLost")
        assert.strictEqual(scenario.sent.length, 0)

        const email = (yield* scenario.list).find(
          (found) => found.recipientId === scenario.people.owner,
        )!

        assert.deepStrictEqual(
          [email.status, email.reason, email.attempts.map((attempt) => attempt.status)],
          ["reconciling", "lease-expired", ["unknown"]],
        )
      }).pipe(Effect.provide(scenario.runtime)),
    ),
  60_000,
)

it.effect.skipIf(databaseUrl === undefined)(
  "refuses a worker without the send capability",
  () =>
    withScenario((scenario) =>
      Effect.gen(function* () {
        const emails = yield* EscalationEmailService

        yield* scenario.escalate(0)
        yield* scenario.deliver

        const stranger = { userAccountId: "stranger", sessionId: "stranger-session" }

        const denied = yield* runEscalationEmailsOnce({
          ...scenario.scope,
          principal: stranger,
          workerId: "stranger",
          sender,
        }).pipe(Effect.flip)

        assert.strictEqual(denied._tag, "AuthorizationDenied")

        // Reading communications alone does not show situations and who answers for them.
        const unread = yield* emails
          .list({
            ...scenario.scope,
            principal: { userAccountId: scenario.people.reader, sessionId: "reader" },
          })
          .pipe(Effect.flip)

        assert.strictEqual(unread._tag, "AuthorizationDenied")

        // The refused worker claimed nothing, so the job still waits for one that may send.
        const jobs = yield* rows(scenario.client<{ attempts: number }[]>`
          select attempts from process.jobs where job_type = 'communication.escalation.send'
        `)

        assert.deepStrictEqual(
          jobs.map((job) => job.attempts),
          [0],
        )
      }).pipe(Effect.provide(scenario.runtime)),
    ),
  60_000,
)

it.effect.skipIf(databaseUrl === undefined)(
  "records one decision for a message that waits for an operator, and sends nothing for it",
  () =>
    withScenario((scenario) =>
      Effect.gen(function* () {
        const { client, people, scope } = scenario
        const emails = yield* EscalationEmailService

        const waiting = emails
          .list({ ...scope, waiting: true })
          .pipe(Effect.map((page) => page.emails))

        // Level one is not confirmed by the provider; level two is refused by it.
        scenario.reply.now = "unknown"
        yield* scenario.escalate(0)
        yield* scenario.pass
        scenario.reply.now = "permanent"
        yield* scenario.escalate(1)
        yield* scenario.pass

        const [unconfirmed, refused] = yield* waiting
        assert.deepStrictEqual(
          [unconfirmed, refused].map((email) => [email!.recipientId, email!.status]),
          [
            [people.owner, "reconciling"],
            [people.supervisor, "failed"],
          ],
        )

        // A refused message cannot have arrived, and a skipped one was never waiting.
        const skipped = (yield* emails.list({ ...scope, status: "skipped" })).emails[0]!

        for (const [email, resolution] of [
          [refused!, "delivered"],
          [skipped, "closed"],
        ] as const) {
          const { communicationId } = email

          assert.strictEqual(
            (yield* Effect.flip(emails.resolve({ ...scope, communicationId, resolution })))._tag,
            "EscalationNotWaiting",
          )

          const insert = Effect.tryPromise({
            try: async () =>
              await client`
              insert into communication.escalation_resolutions
                (tenant_id, message_id, resolution, resolved_by, session_id)
              values (${scope.tenantId}, ${communicationId}, ${resolution}, 'a', 'b')
            `,
            catch: postgresConstraint,
          })

          assert.strictEqual(yield* Effect.flip(insert), "escalation_resolutions_waiting")
        }

        assert.strictEqual(
          (yield* Effect.flip(
            emails.resolve({ ...scope, communicationId: uuidv7(), resolution: "closed" }),
          ))._tag,
          "CommunicationNotFound",
        )

        // Two operators at once: one decision stands, and the other learns of it.
        const { communicationId } = unconfirmed!

        const decisions = yield* Effect.all(
          (["delivered", "informed"] as const).map((resolution) =>
            Effect.result(emails.resolve({ ...scope, communicationId, resolution })),
          ),
          { concurrency: "unbounded" },
        )

        assert.deepStrictEqual(
          decisions.filter(Result.isFailure).map((lost) => lost.failure._tag),
          ["EscalationAlreadyResolved"],
        )

        const [decision] = decisions.filter(Result.isSuccess).map((won) => won.success)
        assert.strictEqual(decision!.resolvedBy, scope.principal.userAccountId)

        // Repeating the decision returns it, and it is recorded once.
        assert.deepStrictEqual(
          yield* emails.resolve({ ...scope, communicationId, resolution: decision!.resolution }),
          decision,
        )

        // The message keeps its status and attempt, leaves the waiting list, and is not sent again.
        const resolved = (yield* scenario.list).find(
          (email) => email.communicationId === communicationId,
        )!

        assert.deepStrictEqual(
          [resolved.status, resolved.attempts.length, resolved.resolution],
          ["reconciling", 1, decision],
        )
        assert.deepStrictEqual(
          (yield* waiting).map((email) => email.communicationId),
          [refused!.communicationId],
        )
        yield* scenario.makeDue()
        yield* scenario.pass
        assert.strictEqual(scenario.sent.length, 2)

        for (const change of [
          client`update communication.escalation_resolutions set resolution = 'closed'`,
          client`delete from communication.escalation_resolutions`,
        ]) {
          assert.strictEqual(
            yield* Effect.flip(
              Effect.tryPromise({ try: async () => await change, catch: postgresConstraint }),
            ),
            "escalation_resolutions_immutable",
          )
        }

        // Deciding needs the right to send and the right to read situations; each alone is refused.
        for (const userAccountId of [people.supervisor, people.sender]) {
          assert.strictEqual(
            (yield* Effect.flip(
              emails.resolve({
                tenantId: scope.tenantId,
                principal: { userAccountId, sessionId: "operator" },
                communicationId: refused!.communicationId,
                resolution: "informed",
              }),
            ))._tag,
            "AuthorizationDenied",
          )
        }

        // Pages follow each other without a gap or a repeat.
        const all = yield* scenario.list
        const first = yield* emails.list({ ...scope, limit: 2 })
        const rest = yield* emails.list({ ...scope, cursor: first.nextCursor! })
        assert.strictEqual(first.emails.length, 2)
        assert.strictEqual(rest.nextCursor, null)

        // The count covers the tenant, not the page.
        const undecided = yield* emails.list({ ...scope, waiting: true })
        assert.strictEqual(first.waitingCount, undecided.emails.length)
        assert.strictEqual(rest.waitingCount, undecided.emails.length)

        assert.deepStrictEqual(
          [...first.emails, ...rest.emails].map((email) => email.communicationId),
          all.map((email) => email.communicationId),
        )
      }).pipe(Effect.provide(scenario.runtime)),
    ),
  60_000,
)

it.effect.skipIf(databaseUrl === undefined)(
  "has the database refuse a changed, reopened, duplicated, or deleted message",
  () =>
    withScenario((scenario) =>
      Effect.gen(function* () {
        const { client } = scenario
        scenario.reply.now = "temporary"
        yield* scenario.escalate(0)
        yield* scenario.pass

        const violated = (query: PromiseLike<unknown>) =>
          Effect.tryPromise({ try: async () => await query, catch: postgresConstraint }).pipe(
            Effect.flip,
          )

        // A queued message may not start an attempt more than a day after the escalation.
        assert.strictEqual(
          yield* violated(client`
            update communication.escalation_messages
            set status = 'sending', attempt_count = attempt_count + 1, attempt_id = uuidv7(),
              started_at = escalated_at + interval '25 hours'
            where status = 'queued'
          `),
          "escalation_messages_transition",
        )

        scenario.reply.now = "accepted"
        yield* scenario.makeDue()
        yield* scenario.pass

        assert.strictEqual(
          yield* violated(client`update communication.escalation_messages set subject = 'x'`),
          "escalation_messages_identity",
        )
        assert.strictEqual(
          yield* violated(client`
            update communication.escalation_messages
            set status = 'sending', attempt_count = attempt_count + 1, attempt_id = uuidv7(),
              started_at = now()
            where status = 'accepted'
          `),
          "escalation_messages_transition",
        )
        assert.strictEqual(
          yield* violated(client`delete from communication.escalation_messages`),
          "escalation_messages_immutable",
        )
        assert.strictEqual(
          yield* violated(client`
            insert into communication.escalation_messages (tenant_id, event_id, situation_id,
              escalation_level, recipient_id, recipient_address, artifact_id, subject, html, text,
              escalated_at, status)
            select tenant_id, event_id, situation_id, escalation_level, recipient_id,
              recipient_address, artifact_id, subject, html, text, escalated_at, 'queued'
            from communication.escalation_messages where status = 'accepted'
          `),
          "escalation_messages_recipient_key",
        )
      }),
    ),
  60_000,
)
