import { and, asc, count, desc, eq, gt, inArray, isNull, lt, max, ne, or, sql } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import {
  reminderHolds,
  reminderItems,
  reminderMessages,
  reminderPolicies,
  reminderRuns,
} from "../../../../db/schema/communication.ts"
import {
  Database,
  DatabaseFailure,
  isDatabaseConstraint,
  isSmtpAsciiMailbox,
  omitUndefined,
  sha256Hex,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import type { Principal } from "../../../../framework/modules/auth/mod.ts"
import {
  AuthorizationService,
  legalEntityCommand,
  reachingCommand,
  changeRule,
} from "../../../../framework/modules/authorization/mod.ts"
import { ExchangeRateService } from "../../accounting/mod.ts"
import { BillingService } from "../../billing/mod.ts"
import {
  LegalEntityDayService,
  PartyCapabilities,
  PartyContactService,
  PartyService,
} from "../../party/mod.ts"
import { ProcessCommunicationJobTypes } from "../../process/mod.ts"
import { SettlementService } from "../../settlement/mod.ts"
import { CommunicationCapabilities } from "./capabilities.ts"
import { makeEmailDelivery, type QueuedEmail } from "./email-delivery.ts"
import {
  CommunicationStateFailure,
  ReminderHoldNotFound,
  ReminderRunIdInUse,
  ReminderRunNotFound,
  ReminderSubjectNotFound,
} from "./errors.ts"
import {
  GetReminderPolicyInput,
  HoldRemindersInput,
  ListReminderHoldsInput,
  ListReminderRunsInput,
  ProposeRemindersInput,
  ReleaseReminderHoldInput,
  ReminderHold,
  type ReminderLeftOut,
  type ReminderPolicy,
  ReminderProposal,
  ReminderRun,
  ReminderRunInput,
  ReminderRunSummary,
  SetReminderPolicyInput,
  StartReminderRunInput,
} from "./reminder-contract.ts"
import { reminderEmail } from "./reminder-email.ts"
import { type AssessedCustomer, assessCustomer, defaultReminderPolicy } from "./reminder-rules.ts"

type Entity = {
  readonly principal: Principal
  readonly tenantId: string
  readonly legalEntityId: string
}

type MessageRow = typeof reminderMessages.$inferSelect

type Reviewed = Schema.Schema.Type<typeof StartReminderRunInput>["messages"][number]

/** Which part of the books to look at; everything of the legal entity when nothing is named. */
interface Focus {
  readonly partyId?: string
  /** A message that does not count as an earlier or another one, because it is the one asked about. */
  readonly messageId?: string
}

/** Sent, or possibly sent: a customer may have read it. */
const mayHaveArrived = inArray(reminderMessages.status, ["accepted", "reconciling"])

const decoded = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError(
      (cause) => new DatabaseFailure({ operation: "communication.reminder.decode", cause }),
    ),
  )

/** The day a message was sent, in the legal entity's own time zone. */
const dayIn = (timeZone: string, at: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, dateStyle: "short" }).format(at)

const byParty = <T extends { readonly partyId: string }>(rows: ReadonlyArray<T>) =>
  Map.groupBy(rows, (row) => row.partyId)

/**
 * Reminds customers of overdue invoices (ADR-0201): a person reviews a proposal and starts the run,
 * and every message is checked and written again right before it leaves.
 */
export const makeReminderService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const ofEntity = legalEntityCommand(authorization)
  const reaching = reachingCommand(authorization)
  const billing = yield* BillingService
  const settlement = yield* SettlementService
  const exchange = yield* ExchangeRateService
  const parties = yield* PartyService
  const contacts = yield* PartyContactService
  const days = yield* LegalEntityDayService

  const policyOf = ({ tenantId, legalEntityId }: Entity) =>
    database
      .query(
        (db) =>
          db
            .select({
              legalEntityId: reminderPolicies.legalEntityId,
              levelFromDays: reminderPolicies.levelFromDays,
              intervalDays: reminderPolicies.intervalDays,
            })
            .from(reminderPolicies)
            .where(
              and(
                eq(reminderPolicies.tenantId, tenantId),
                eq(reminderPolicies.legalEntityId, legalEntityId),
              ),
            ),
        "communication.reminder_policy.get",
      )
      .pipe(
        Effect.map(([row]): ReminderPolicy => row ?? { legalEntityId, ...defaultReminderPolicy }),
      )

  /** The holds that apply on a day; one with an end stops by itself. */
  const holdsOn = ({ tenantId, legalEntityId }: Entity, today: string, partyId?: string) =>
    database.query(
      (db) =>
        db
          .select()
          .from(reminderHolds)
          .where(
            and(
              eq(reminderHolds.tenantId, tenantId),
              eq(reminderHolds.legalEntityId, legalEntityId),
              isNull(reminderHolds.releasedAt),
              or(isNull(reminderHolds.until), gt(reminderHolds.until, today)),
              partyId === undefined ? undefined : eq(reminderHolds.partyId, partyId),
            ),
          )
          .orderBy(asc(reminderHolds.createdAt), asc(reminderHolds.id)),
      "communication.reminder_hold.list",
    )

  /** What customers were sent before, and what is on its way to them. */
  const history = Effect.fnUntraced(function* (
    { tenantId, legalEntityId }: Entity,
    { partyId, messageId }: Focus,
  ) {
    const ofFocus = and(
      eq(reminderMessages.tenantId, tenantId),
      eq(reminderMessages.legalEntityId, legalEntityId),
      partyId === undefined ? undefined : eq(reminderMessages.partyId, partyId),
      messageId === undefined ? undefined : ne(reminderMessages.id, messageId),
    )

    const open = yield* database.query(
      (db) =>
        db
          .select({ partyId: reminderMessages.partyId })
          .from(reminderMessages)
          .where(and(ofFocus, inArray(reminderMessages.status, ["queued", "sending"]))),
      "communication.reminder.in_progress",
    )

    const last = yield* database.query(
      (db) =>
        db
          .selectDistinctOn([reminderMessages.partyId], {
            partyId: reminderMessages.partyId,
            contactId: reminderMessages.contactId,
            at: reminderMessages.startedAt,
          })
          .from(reminderMessages)
          .where(and(ofFocus, mayHaveArrived))
          .orderBy(reminderMessages.partyId, desc(reminderMessages.startedAt)),
      "communication.reminder.last",
    )

    const levels = yield* database.query(
      (db) =>
        db
          .select({ invoiceId: reminderItems.invoiceId, level: max(reminderItems.level) })
          .from(reminderItems)
          .innerJoin(
            reminderMessages,
            and(
              eq(reminderMessages.tenantId, reminderItems.tenantId),
              eq(reminderMessages.id, reminderItems.messageId),
            ),
          )
          .where(and(ofFocus, mayHaveArrived, isNull(reminderItems.leftOut)))
          .groupBy(reminderItems.invoiceId),
      "communication.reminder.levels",
    )

    return {
      inProgress: new Set(open.map((row) => row.partyId)),
      last: new Map(last.map((row) => [row.partyId, row])),
      remindedAt: new Map(levels.map((row) => [row.invoiceId, row.level ?? 0])),
    }
  })

  /** Every customer with something overdue today, by the rules of the legal entity. */
  const assess = Effect.fnUntraced(function* (
    entity: Entity,
    focus: Focus,
    /** Only these invoices, when a person already chose them. */
    chosen?: ReadonlySet<string>,
  ) {
    const { today, timeZone } = yield* days.current(entity)
    const policy = yield* policyOf(entity)
    const books = { ...entity, side: "receivable" as const, asOf: today }
    const report = { ...books, ...omitUndefined({ partyId: focus.partyId }) }
    const overdue = yield* settlement.listOverdue(report)
    const aging = yield* settlement.aging(report)
    const credits = new Map(aging.rows.map((row) => [row.partyId, row.unapplied]))
    const holds = byParty(yield* holdsOn(entity, today, focus.partyId))
    const { inProgress, last, remindedAt } = yield* history(entity, focus)

    const kept =
      chosen === undefined ? overdue : overdue.filter(({ invoiceId }) => chosen.has(invoiceId))

    const customers = [...byParty(kept)].map(([partyId, documents]) => {
      const lastAt = last.get(partyId)?.at ?? null

      return {
        partyId,
        lastContactId: last.get(partyId)?.contactId ?? null,
        ...assessCustomer(
          {
            overdue: documents,
            held: new Set((holds.get(partyId) ?? []).map((hold) => hold.invoiceId)),
            remindedAt,
            unappliedCredit: credits.get(partyId) ?? "0.00",
            inProgress: inProgress.has(partyId),
            lastReminded: lastAt === null ? null : dayIn(timeZone, lastAt),
            today,
          },
          policy,
        ),
      }
    })

    return { today, policy, customers }
  })

  /** The contacts of a customer that a message can reach. */
  const reachable = ({ principal, tenantId }: Entity, partyId: string) =>
    contacts
      .getContactBook({ principal, tenantId, partyId })
      .pipe(
        Effect.map((book) =>
          book.contacts.flatMap(({ id: contactId, name, email }) =>
            email !== null && isSmtpAsciiMailbox(email)
              ? [{ contactId, name, address: email }]
              : [],
          ),
        ),
      )

  /** Who would be reminded of what now, and who would not and why. It stores and sends nothing. */
  const propose = Effect.fn("ReminderService.propose")(function* (
    input: Schema.Codec.Encoded<typeof ProposeRemindersInput>,
  ) {
    const entity = yield* ofEntity(
      ProposeRemindersInput,
      CommunicationCapabilities.reminderRead,
    )(input)

    const { today, policy, customers } = yield* assess(entity, {})

    const rows = yield* Effect.forEach(customers, ({ lastContactId, ...customer }) =>
      reachable(entity, customer.partyId).pipe(
        Effect.map((found) => {
          const known = found.find(({ contactId }) => contactId === lastContactId)
          const only = found.length === 1 ? found[0] : undefined

          return {
            ...customer,
            leftOut: customer.leftOut ?? (found.length === 0 ? ("no-address" as const) : null),
            contacts: found,
            suggestedContactId: (known ?? only)?.contactId ?? null,
          }
        }),
      ),
    )

    return yield* decoded(ReminderProposal, {
      legalEntityId: entity.legalEntityId,
      asOf: today,
      policy,
      customers: rows,
    })
  })

  const messageKey = (tenantId: string, id: string) =>
    and(eq(reminderMessages.tenantId, tenantId), eq(reminderMessages.id, id))

  /** Why this customer gets nothing now, the address included. */
  const refusalOf = Effect.fnUntraced(function* (
    entity: Entity,
    customer: AssessedCustomer | undefined,
    to: Pick<Reviewed, "partyId" | "contactId" | "address">,
  ) {
    if (customer === undefined) return "nothing-left" as const

    if (customer.leftOut !== null) return customer.leftOut

    const contact = (yield* reachable(entity, to.partyId)).find(
      ({ contactId }) => contactId === to.contactId,
    )

    if (contact === undefined) return "no-address" as const

    return contact.address === to.address ? null : ("address-changed" as const)
  })

  const invoicesOf = (tenantId: string, messageId: string) =>
    database
      .query(
        (db) =>
          db
            .select({ invoiceId: reminderItems.invoiceId })
            .from(reminderItems)
            .where(
              and(eq(reminderItems.tenantId, tenantId), eq(reminderItems.messageId, messageId)),
            ),
        "communication.reminder.invoices",
      )
      .pipe(Effect.map((rows) => rows.map((row) => row.invoiceId)))

  /** What the message says of each invoice, or why it says nothing. */
  const recordItems = (
    { tenantId, id }: Pick<MessageRow, "tenantId" | "id">,
    invoiceIds: ReadonlyArray<string>,
    customer: AssessedCustomer | undefined,
    isSent: boolean,
  ) => {
    const items = new Map(customer?.items.map((item) => [item.invoiceId, item]))

    return Effect.forEach(
      invoiceIds,
      (invoiceId) => {
        const item = items.get(invoiceId)
        const leftOut = item === undefined ? "no-longer-overdue" : item.leftOut

        const said =
          item === undefined || leftOut !== null || !isSent
            ? { amount: null, level: null }
            : { amount: item.openAmount, level: item.level }

        return database.query(
          (db) =>
            db
              .update(reminderItems)
              .set({ ...said, leftOut })
              .where(
                and(
                  eq(reminderItems.tenantId, tenantId),
                  eq(reminderItems.messageId, id),
                  eq(reminderItems.invoiceId, invoiceId),
                ),
              ),
          "communication.reminder.record_item",
        )
      },
      { discard: true },
    )
  }

  /** The message with what is still true now, or why there is nothing left to say. */
  const rewrite = Effect.fnUntraced(function* (email: QueuedEmail, principal: Principal) {
    const { tenantId, id } = email

    const [row] = yield* database.query(
      (db) => db.select().from(reminderMessages).where(messageKey(tenantId, id)),
      "communication.reminder.get",
    )

    if (row === undefined) {
      return yield* Effect.fail(new CommunicationStateFailure({ reason: "message is missing" }))
    }

    const { partyId, legalEntityId } = row
    const entity = { principal, tenantId, legalEntityId }
    const invoiceIds = yield* invoicesOf(tenantId, id)

    const { today, customers } = yield* assess(
      entity,
      { partyId, messageId: id },
      new Set(invoiceIds),
    )

    const customer = customers[0]
    const refusal = yield* refusalOf(entity, customer, { ...row, address: row.recipientAddress })
    yield* recordItems(row, invoiceIds, customer, refusal === null)

    if (refusal !== null || customer === undefined) {
      return { ends: { status: "skipped", reason: refusal ?? "nothing-left" } } as const
    }

    const names = yield* parties.lockDocumentParties({ ...entity, counterpartyId: partyId })

    const currency = (yield* exchange.legalEntityCurrencies({
      principal,
      tenantId,
      legalEntityIds: [legalEntityId],
    })).get(legalEntityId)

    const content = reminderEmail({
      customer,
      customerName: names.counterparty.name,
      issuerName: names.issuer.name,
      language: names.documentLanguage,
      currency: currency ?? "",
      today,
    })

    yield* database.query(
      (db) =>
        db
          .update(reminderMessages)
          .set({ ...content, level: customer.level })
          .where(messageKey(tenantId, id)),
      "communication.reminder.rewrite",
    )

    return { email: { ...email, ...content } }
  })

  const delivery = yield* makeEmailDelivery({
    jobType: ProcessCommunicationJobTypes.reminderSend,
    fencePrefix: "communication.reminder",
    lock: (tenantId, id) =>
      database
        .query(
          (db) => db.select().from(reminderMessages).where(messageKey(tenantId, id)).for("update"),
          "communication.reminder.lock",
        )
        .pipe(
          Effect.map(([row]) =>
            row === undefined
              ? undefined
              : {
                  ...row,
                  // Written before the first attempt, so an empty text never leaves.
                  subject: row.subject ?? "",
                  html: row.html ?? "",
                  text: row.text ?? "",
                  due: row.createdAt,
                },
          ),
        ),
    recheck: rewrite,
    change: (tenantId, id, next) =>
      database
        .query(
          (db) => db.update(reminderMessages).set(next).where(messageKey(tenantId, id)),
          "communication.reminder.change",
        )
        .pipe(Effect.asVoid),
  })

  const runOf = (tenantId: string, runId: string) =>
    database
      .query(
        (db) =>
          db
            .select()
            .from(reminderRuns)
            .where(and(eq(reminderRuns.tenantId, tenantId), eq(reminderRuns.id, runId))),
        "communication.reminder_run.get",
      )
      .pipe(Effect.map(([row]) => row))

  const present = Effect.fnUntraced(function* (run: typeof reminderRuns.$inferSelect) {
    const { tenantId, id: runId } = run

    const messages = yield* database.query(
      (db) =>
        db
          .select()
          .from(reminderMessages)
          .where(and(eq(reminderMessages.tenantId, tenantId), eq(reminderMessages.runId, runId)))
          .orderBy(asc(reminderMessages.id)),
      "communication.reminder_run.messages",
    )

    const items = yield* database.query(
      (db) =>
        db
          .select()
          .from(reminderItems)
          .where(
            and(
              eq(reminderItems.tenantId, tenantId),
              inArray(
                reminderItems.messageId,
                messages.map((message) => message.id),
              ),
            ),
          )
          .orderBy(asc(reminderItems.dueDate), asc(reminderItems.invoiceId)),
      "communication.reminder_run.items",
    )

    const itemsOf = Map.groupBy(items, (item) => item.messageId)

    return yield* decoded(ReminderRun, {
      runId,
      legalEntityId: run.legalEntityId,
      asOf: run.asOf,
      startedBy: run.startedBy,
      startedAt: run.createdAt.toISOString(),
      messages: messages.map((message) => ({
        messageId: message.id,
        partyId: message.partyId,
        contactId: message.contactId,
        to: message.recipientAddress,
        level: message.level,
        // SAFETY: the table's check allows only these; decoding fails on any other.
        status: message.status as ReminderRun["messages"][number]["status"],
        reason: message.reason,
        attemptCount: message.attemptCount,
        lastAttemptAt: message.startedAt?.toISOString() ?? null,
        items: (itemsOf.get(message.id) ?? []).map((item) => ({
          invoiceId: item.invoiceId,
          number: item.number,
          dueDate: item.dueDate,
          amount: item.amount,
          // SAFETY: the table's check allows only these; decoding fails on any other.
          leftOut: item.leftOut as ReminderRun["messages"][number]["items"][number]["leftOut"],
        })),
      })),
    })
  })

  /** Stores one reviewed reminder, queued when it can still be sent and with the reason otherwise. */
  const storeMessage = Effect.fnUntraced(function* (
    entity: Entity,
    runId: string,
    reviewed: Reviewed,
    all: AssessedCustomer | undefined,
    chosen: AssessedCustomer | undefined,
  ) {
    const { tenantId, legalEntityId } = entity
    const id = uuidv7()
    const refusal = yield* refusalOf(entity, chosen, reviewed)

    const insert = (reason: ReminderLeftOut | null) =>
      database.query(
        (db) =>
          db
            .insert(reminderMessages)
            .values({
              id,
              tenantId,
              runId,
              legalEntityId,
              partyId: reviewed.partyId,
              contactId: reviewed.contactId,
              recipientAddress: reviewed.address,
              artifactId: uuidv7(),
              level: chosen?.level ?? null,
              status: reason === null ? "queued" : "skipped",
              reason,
            })
            // Another run may have queued this customer at the same moment.
            .onConflictDoNothing()
            .returning({ id: reminderMessages.id }),
        "communication.reminder.queue",
      )

    const stored = yield* insert(refusal)
    const isQueued = refusal === null && stored.length > 0

    if (stored.length === 0) yield* insert("in-progress")

    const known = new Map(all?.items.map((item) => [item.invoiceId, item]))

    yield* database.query(
      (db) =>
        db.insert(reminderItems).values(
          [...new Set(reviewed.invoiceIds)].map((invoiceId) => {
            const item = known.get(invoiceId)

            return {
              tenantId,
              messageId: id,
              invoiceId,
              number: item?.number ?? null,
              dueDate: item?.dueDate ?? null,
              leftOut: item === undefined ? "no-longer-overdue" : item.leftOut,
            }
          }),
        ),
      "communication.reminder.items",
    )

    if (isQueued) yield* delivery.enqueue(tenantId, id)
  })

  /**
   * Starts the reviewed run. What changed since the review stops only the reminder it belongs to,
   * and the run says why.
   */
  const start = Effect.fn("ReminderService.startRun")(function* (
    input: Schema.Codec.Encoded<typeof StartReminderRunInput>,
  ) {
    const request = yield* ofEntity(
      StartReminderRunInput,
      CommunicationCapabilities.reminderRunStart,
    )(input)

    const { principal, tenantId, legalEntityId, runId, messages } = request
    const entity = { principal, tenantId, legalEntityId }
    const contentHash = yield* sha256Hex(JSON.stringify([legalEntityId, messages]))

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const { today, customers } = yield* assess(entity, {})

        const [created] = yield* database.query(
          (db) =>
            db
              .insert(reminderRuns)
              .values({
                id: runId,
                tenantId,
                legalEntityId,
                asOf: today,
                contentHash,
                startedBy: principal.userAccountId,
              })
              .onConflictDoNothing()
              .returning(),
          "communication.reminder_run.start",
        )

        if (created === undefined) {
          const stored = yield* runOf(tenantId, runId)

          return stored?.contentHash === contentHash
            ? yield* present(stored)
            : yield* Effect.fail(new ReminderRunIdInUse({ tenantId, runId }))
        }

        const chosen = yield* assess(
          entity,
          {},
          new Set(messages.flatMap(({ invoiceIds }) => invoiceIds)),
        )

        const find = (from: typeof customers, partyId: string) =>
          from.find((customer) => customer.partyId === partyId)

        yield* Effect.forEach(
          messages,
          (reviewed) =>
            storeMessage(
              entity,
              runId,
              reviewed,
              find(customers, reviewed.partyId),
              find(chosen.customers, reviewed.partyId),
            ),
          { discard: true },
        )

        return yield* present(created)
      }),
      "communication.reminder_run.start_transaction",
    )
  })

  /** The run when the caller may use it in the legal entity it belongs to. */
  const reachRun = Effect.fnUntraced(function* (
    input: Schema.Codec.Encoded<typeof ReminderRunInput>,
    capability: (typeof CommunicationCapabilities)["reminderRead" | "reminderRunStart"],
  ) {
    const { decoded: request, require } = yield* reaching(ReminderRunInput, capability)(input)
    const { principal, tenantId, runId } = request
    const run = yield* runOf(tenantId, runId)

    if (run === undefined) return yield* Effect.fail(new ReminderRunNotFound({ tenantId, runId }))

    yield* require(run.legalEntityId)
    // A run shows the addresses of customers.
    yield* authorization.authorize({ principal, tenantId, capability: PartyCapabilities.partyRead })

    return run
  })

  const getRun = Effect.fn("ReminderService.getRun")(function* (
    input: Schema.Codec.Encoded<typeof ReminderRunInput>,
  ) {
    return yield* present(yield* reachRun(input, CommunicationCapabilities.reminderRead))
  })

  /** Takes back what no worker has started to send. */
  const withdrawRun = Effect.fn("ReminderService.withdrawRun")(function* (
    input: Schema.Codec.Encoded<typeof ReminderRunInput>,
  ) {
    const run = yield* reachRun(input, CommunicationCapabilities.reminderRunStart)

    yield* database.query(
      (db) =>
        db
          .update(reminderMessages)
          .set({ status: "skipped", reason: "withdrawn" })
          .where(
            and(
              eq(reminderMessages.tenantId, run.tenantId),
              eq(reminderMessages.runId, run.id),
              eq(reminderMessages.status, "queued"),
            ),
          ),
      "communication.reminder_run.withdraw",
    )

    return yield* present(run)
  })

  /** The runs of a legal entity, the latest first, with how many messages ended how. */
  const listRuns = Effect.fn("ReminderService.listRuns")(function* (
    input: Schema.Codec.Encoded<typeof ListReminderRunsInput>,
  ) {
    const {
      tenantId,
      legalEntityId,
      cursor,
      limit = 50,
    } = yield* ofEntity(ListReminderRunsInput, CommunicationCapabilities.reminderRead)(input)

    const runs = yield* database.query(
      (db) =>
        db
          .select()
          .from(reminderRuns)
          .where(
            and(
              eq(reminderRuns.tenantId, tenantId),
              eq(reminderRuns.legalEntityId, legalEntityId),
              cursor === undefined ? undefined : lt(reminderRuns.id, cursor),
            ),
          )
          .orderBy(desc(reminderRuns.id))
          .limit(limit),
      "communication.reminder_run.list",
    )

    const counts = yield* database.query(
      (db) =>
        db
          .select({
            runId: reminderMessages.runId,
            status: reminderMessages.status,
            messages: count(),
          })
          .from(reminderMessages)
          .where(
            and(
              eq(reminderMessages.tenantId, tenantId),
              inArray(
                reminderMessages.runId,
                runs.map((run) => run.id),
              ),
            ),
          )
          .groupBy(reminderMessages.runId, reminderMessages.status)
          .orderBy(reminderMessages.status),
      "communication.reminder_run.counts",
    )

    return yield* Schema.decodeUnknownEffect(Schema.Array(ReminderRunSummary))(
      runs.map((run) => ({
        runId: run.id,
        legalEntityId,
        asOf: run.asOf,
        startedBy: run.startedBy,
        startedAt: run.createdAt.toISOString(),
        counts: counts.filter(({ runId }) => runId === run.id),
      })),
    )
  })

  const getPolicy = Effect.fn("ReminderService.getPolicy")(function* (
    input: Schema.Codec.Encoded<typeof GetReminderPolicyInput>,
  ) {
    return yield* policyOf(
      yield* ofEntity(GetReminderPolicyInput, CommunicationCapabilities.reminderRead)(input),
    )
  })

  const setPolicy = Effect.fn("ReminderService.setPolicy")(function* (
    input: Schema.Codec.Encoded<typeof SetReminderPolicyInput>,
  ) {
    const request = yield* ofEntity(
      SetReminderPolicyInput,
      CommunicationCapabilities.reminderPolicyConfigure,
    )(input)

    const { principal, tenantId, legalEntityId, intervalDays, reason, reference } = request

    const values = {
      levelFromDays: [...request.levelFromDays],
      intervalDays,
      setBy: principal.userAccountId,
    }

    yield* changeRule(database, {
      tenantId,
      changedBy: principal.userAccountId,
      rule: "communication.reminder_policy",
      legalEntityId,
      note: { reason, reference },
      read: policyOf(request),
      write: database
        .query(
          (db) =>
            db
              .insert(reminderPolicies)
              .values({ tenantId, legalEntityId, ...values })
              .onConflictDoUpdate({
                target: [reminderPolicies.tenantId, reminderPolicies.legalEntityId],
                set: { ...values, updatedAt: sql`now()` },
              }),
          "communication.reminder_policy.set",
        )
        .pipe(
          Effect.mapError((error) =>
            isDatabaseConstraint(error, "reminder_policies_legal_entity_fkey", "23503")
              ? new ReminderSubjectNotFound({ tenantId, subjectId: legalEntityId })
              : error,
          ),
        ),
    })

    return yield* policyOf(request)
  })

  const holdView = (row: typeof reminderHolds.$inferSelect) =>
    Schema.decodeUnknownEffect(ReminderHold)({
      holdId: row.id,
      legalEntityId: row.legalEntityId,
      partyId: row.partyId,
      invoiceId: row.invoiceId,
      kind: row.kind,
      until: row.until,
      reason: row.reason,
      setBy: row.setBy,
      setAt: row.createdAt.toISOString(),
    })

  const listHolds = Effect.fn("ReminderService.listHolds")(function* (
    input: Schema.Codec.Encoded<typeof ListReminderHoldsInput>,
  ) {
    const entity = yield* ofEntity(
      ListReminderHoldsInput,
      CommunicationCapabilities.reminderRead,
    )(input)

    const { today } = yield* days.current(entity)

    return yield* Effect.forEach(yield* holdsOn(entity, today), holdView)
  })

  const releaseWhere = (tenantId: string, userAccountId: string, which: ReturnType<typeof and>) =>
    database.query(
      (db) =>
        db
          .update(reminderHolds)
          .set({ releasedAt: sql`now()`, releasedBy: userAccountId })
          .where(and(eq(reminderHolds.tenantId, tenantId), isNull(reminderHolds.releasedAt), which))
          .returning(),
      "communication.reminder_hold.release",
    )

  /** Stops reminders for one open invoice or a whole customer, in place of an earlier hold on it. */
  const hold = Effect.fn("ReminderService.hold")(function* (
    input: Schema.Codec.Encoded<typeof HoldRemindersInput>,
  ) {
    const request = yield* ofEntity(
      HoldRemindersInput,
      CommunicationCapabilities.reminderHoldSet,
    )(input)

    const { principal, tenantId, legalEntityId, partyId, invoiceId, kind, until, reason } = request
    const missing = (subjectId: string) => new ReminderSubjectNotFound({ tenantId, subjectId })
    const setBy = principal.userAccountId

    if (invoiceId !== null) {
      const { today: asOf } = yield* days.current(request)

      const open = yield* billing.listOpenItems({
        principal,
        tenantId,
        legalEntityId,
        partyId,
        side: "receivable",
        asOf,
      })

      if (!open.some((item) => item.invoiceId === invoiceId)) {
        return yield* Effect.fail(missing(invoiceId))
      }
    }

    return yield* database.withTransaction(
      Effect.gen(function* () {
        yield* releaseWhere(
          tenantId,
          setBy,
          and(
            eq(reminderHolds.legalEntityId, legalEntityId),
            eq(reminderHolds.partyId, partyId),
            invoiceId === null
              ? isNull(reminderHolds.invoiceId)
              : eq(reminderHolds.invoiceId, invoiceId),
          ),
        )

        const [row] = yield* database
          .query(
            (db) =>
              db
                .insert(reminderHolds)
                .values({ tenantId, legalEntityId, partyId, invoiceId, kind, until, reason, setBy })
                .returning(),
            "communication.reminder_hold.set",
          )
          .pipe(
            Effect.mapError((error) =>
              isDatabaseConstraint(error, "reminder_holds_party_fkey", "23503")
                ? missing(partyId)
                : error,
            ),
          )

        return yield* holdView(row!)
      }),
      "communication.reminder_hold.set_transaction",
    )
  })

  const releaseHold = Effect.fn("ReminderService.releaseHold")(function* (
    input: Schema.Codec.Encoded<typeof ReleaseReminderHoldInput>,
  ) {
    const { decoded: request, require } = yield* reaching(
      ReleaseReminderHoldInput,
      CommunicationCapabilities.reminderHoldSet,
    )(input)

    const { principal, tenantId, holdId } = request

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const [row] = yield* releaseWhere(
          tenantId,
          principal.userAccountId,
          eq(reminderHolds.id, holdId),
        )

        if (row === undefined) {
          return yield* Effect.fail(new ReminderHoldNotFound({ tenantId, holdId }))
        }

        yield* require(row.legalEntityId)

        return yield* holdView(row)
      }),
      "communication.reminder_hold.release_transaction",
    )
  })

  return {
    propose,
    startRun: start,
    withdrawRun,
    getRun,
    listRuns,
    getPolicy,
    setPolicy,
    listHolds,
    hold,
    releaseHold,
    start: delivery.start,
    finish: delivery.finish,
  }
})

export type ReminderService = Effect.Success<typeof makeReminderService>

export const ReminderService = Context.Service<ReminderService>("tumaata/ReminderService")

export const ReminderLive = Layer.effect(ReminderService, makeReminderService)
