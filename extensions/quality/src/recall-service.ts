import { and, asc, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { DocumentsService } from "../../../erp/modules/documents/mod.ts"
import { StockConditionService } from "../../../erp/modules/inventory/mod.ts"
import { Database } from "../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  scopedCommand,
} from "../../../framework/modules/authorization/mod.ts"
import { CustomFieldReferences } from "../../../framework/modules/custom-fields/mod.ts"
import { NumberingService } from "../../../framework/modules/numbering/mod.ts"
import { recallAnswers, recallContacts, recallLots, recalls } from "../db/schema.ts"
import { QualityCapabilities } from "./capabilities.ts"
import { RecallClosed, RecallContactRefused, RecallNotFound, RecallStillOpen } from "./errors.ts"
import {
  AddRecallLotsInput,
  CloseRecallInput,
  ListRecallsInput,
  OpenRecallInput,
  type Recall,
  type RecallContact,
  type RecallDetail,
  RecallInput,
  type RecallLot,
  RecallReport,
  RecallService,
  RecordRecallContactInput,
} from "./recall-contract.ts"
import { reportOf } from "./recall-report.ts"

const RECALL_TYPE = "quality.recall"

type RecallRow = typeof recalls.$inferSelect

type Lot = Schema.Schema.Type<typeof RecallLot>

type Scope = Pick<Schema.Schema.Type<typeof RecallInput>, "principal" | "tenantId">

const storedReport = Schema.decodeUnknownEffect(RecallReport)

const lotKey = ({ itemId, lot }: Lot) => `${itemId}:${lot}`

/** Every lot once, always in the same order, so that two recalls cannot wait for each other. */
const distinct = (lots: ReadonlyArray<Lot>) =>
  [...new Map(lots.map((lot) => [lotKey(lot), lot])).values()].toSorted((left, right) =>
    lotKey(left).localeCompare(lotKey(right)),
  )

const toRecall = (row: RecallRow, lots: ReadonlyArray<Lot>): Recall => ({
  id: row.id,
  legalEntityId: row.legalEntityId,
  number: row.number,
  origin: row.origin,
  reference: row.reference,
  reason: row.reason,
  status: row.closedAt === null ? "open" : "closed",
  lots: lots.map(({ itemId, lot }) => ({ itemId, lot })),
  openedBy: row.openedBy,
  openedAt: row.openedAt.toISOString(),
  closedBy: row.closedBy,
  closedAt: row.closedAt?.toISOString() ?? null,
  closingNote: row.closingNote,
})

export const makeRecallService = Effect.gen(function* () {
  const database = yield* Database
  const authorized = scopedCommand(yield* AuthorizationService)
  const conditions = yield* StockConditionService
  const documents = yield* DocumentsService
  const numbering = yield* NumberingService
  const parties = (yield* CustomFieldReferences).target("party.party")

  // The application registers Party's documents; without them nobody can be named.
  if (parties === undefined) return yield* Effect.die("party.party is not referenceable")

  const lotsOf = (tenantId: string, recallIds: ReadonlyArray<string>) =>
    recallIds.length === 0
      ? Effect.succeed([])
      : database.query(
          (db) =>
            db
              .select()
              .from(recallLots)
              .where(
                and(
                  eq(recallLots.tenantId, tenantId),
                  inArray(recallLots.recallId, [...recallIds]),
                ),
              )
              .orderBy(asc(recallLots.addedAt), asc(recallLots.itemId), asc(recallLots.lot)),
          "quality.recall.lots",
        )

  const withLots = Effect.fnUntraced(function* (row: RecallRow) {
    return toRecall(row, yield* lotsOf(row.tenantId, [row.id]))
  })

  const find = (tenantId: string, recallId: string) =>
    database
      .query(
        (db) =>
          db
            .select()
            .from(recalls)
            .where(and(eq(recalls.tenantId, tenantId), eq(recalls.id, recallId))),
        "quality.recall.find",
      )
      .pipe(Effect.map(([row]) => row))

  const requireRecall = (tenantId: string, recallId: string) =>
    Effect.flatMap(find(tenantId, recallId), (row) =>
      row === undefined
        ? Effect.fail(new RecallNotFound({ tenantId, recallId }))
        : Effect.succeed(row),
    )

  /** The open recall, locked, so that what is recorded and its end come one after the other. */
  const lockOpen = Effect.fnUntraced(function* (tenantId: string, recallId: string) {
    const [row] = yield* database.query(
      (db) =>
        db
          .select()
          .from(recalls)
          .where(and(eq(recalls.tenantId, tenantId), eq(recalls.id, recallId)))
          .for("update"),
      "quality.recall.lock",
    )

    if (row === undefined) return yield* Effect.fail(new RecallNotFound({ tenantId, recallId }))

    return row.closedAt === null
      ? row
      : yield* Effect.fail(new RecallClosed({ tenantId, recallId }))
  })

  /** Adds lots that the recall does not have yet, and blocks each of them everywhere. */
  const take = Effect.fnUntraced(function* (
    { principal, tenantId }: Scope,
    recallId: string,
    lots: ReadonlyArray<Lot>,
    reason: string,
  ) {
    for (const { itemId, lot } of distinct(lots)) {
      yield* conditions.holdLot({ principal, tenantId, itemId, lot, to: "blocked", reason })

      yield* database.query(
        (db) =>
          db
            .insert(recallLots)
            .values({ tenantId, recallId, itemId, lot, addedBy: principal.userAccountId })
            .onConflictDoNothing(),
        "quality.recall.add_lot",
      )
    }
  })

  const open = Effect.fn("RecallService.open")(function* (
    input: Schema.Codec.Encoded<typeof OpenRecallInput>,
  ) {
    const decoded = yield* authorized(OpenRecallInput, QualityCapabilities.recallManage)(input)
    const { principal, tenantId, legalEntityId, recallId, origin, reason, lots } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const existing = yield* find(tenantId, recallId)

        if (existing !== undefined) return yield* withLots(existing)

        const { number } = yield* numbering.allocate({
          tenantId,
          scopeId: legalEntityId,
          documentType: RECALL_TYPE,
          documentId: recallId,
          documentDate: new Date().toISOString().slice(0, 10),
          prefix: "RC/",
        })

        const [row] = yield* database.query(
          (db) =>
            db
              .insert(recalls)
              .values({
                id: recallId,
                tenantId,
                legalEntityId,
                number,
                origin,
                reference: decoded.reference ?? null,
                reason,
                openedBy: principal.userAccountId,
              })
              .returning(),
          "quality.recall.open",
        )

        yield* take(decoded, recallId, lots, reason)

        return yield* withLots(row!)
      }),
      "quality.recall.open.atomic",
    )
  })

  const addLots = Effect.fn("RecallService.addLots")(function* (
    input: Schema.Codec.Encoded<typeof AddRecallLotsInput>,
  ) {
    const decoded = yield* authorized(AddRecallLotsInput, QualityCapabilities.recallManage)(input)
    const { tenantId, recallId, lots, reason } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const row = yield* lockOpen(tenantId, recallId)
        yield* take(decoded, recallId, lots, reason)

        return yield* withLots(row)
      }),
      "quality.recall.add_lots.atomic",
    )
  })

  const list = Effect.fn("RecallService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListRecallsInput>,
  ) {
    const { tenantId, status, limit } = yield* authorized(
      ListRecallsInput,
      QualityCapabilities.recallRead,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(recalls)
          .where(
            and(
              eq(recalls.tenantId, tenantId),
              status === undefined
                ? undefined
                : status === "open"
                  ? isNull(recalls.closedAt)
                  : isNotNull(recalls.closedAt),
            ),
          )
          .orderBy(desc(recalls.openedAt), desc(recalls.id))
          .limit(limit ?? 200),
      "quality.recall.list",
    )

    const lots = Map.groupBy(
      yield* lotsOf(
        tenantId,
        rows.map(({ id }) => id),
      ),
      ({ recallId }) => recallId,
    )

    return rows.map((row) => toRecall(row, lots.get(row.id) ?? []))
  })

  /** What was said, in the order it happened. */
  const contactsOf = Effect.fnUntraced(function* (tenantId: string, recallId: string) {
    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(recallContacts)
          .where(and(eq(recallContacts.tenantId, tenantId), eq(recallContacts.recallId, recallId)))
          .orderBy(asc(recallContacts.happenedOn), asc(recallContacts.recordedAt)),
      "quality.recall.contacts",
    )

    const answers = yield* database.query(
      (db) =>
        db
          .select()
          .from(recallAnswers)
          .where(and(eq(recallAnswers.tenantId, tenantId), eq(recallAnswers.recallId, recallId)))
          .orderBy(asc(recallAnswers.itemId), asc(recallAnswers.lot)),
      "quality.recall.answers",
    )

    const answersOf = Map.groupBy(answers, ({ contactId }) => contactId)

    return rows.map(({ recordedAt, ...row }): RecallContact => ({
      id: row.id,
      partyId: row.partyId,
      kind: row.kind,
      method: row.method,
      person: row.person,
      happenedOn: row.happenedOn,
      note: row.note,
      answers: (answersOf.get(row.id) ?? []).map(({ itemId, lot, held, gone }) => ({
        itemId,
        lot,
        held,
        gone,
      })),
      recordedBy: row.recordedBy,
      recordedAt: recordedAt.toISOString(),
    }))
  })

  /** The recall as it stands, read with the caller's own rights to stock and deliveries. */
  const detail = Effect.fnUntraced(function* (scope: Scope, row: RecallRow) {
    const recall = yield* withLots(row)
    const contacts = yield* contactsOf(row.tenantId, row.id)

    if (row.closingReport !== null) {
      return {
        recall,
        contacts,
        report: yield* storedReport(row.closingReport),
      } satisfies RecallDetail
    }

    const traces = yield* Effect.forEach(recall.lots, ({ itemId, lot }) =>
      documents.lotTrace({
        principal: scope.principal,
        tenantId: scope.tenantId,
        itemId,
        code: lot,
      }),
    )

    const report = reportOf(
      traces.filter((trace) => trace !== null),
      contacts,
    )

    return { recall, contacts, report } satisfies RecallDetail
  })

  const get = Effect.fn("RecallService.get")(function* (
    input: Schema.Codec.Encoded<typeof RecallInput>,
  ) {
    const decoded = yield* authorized(RecallInput, QualityCapabilities.recallRead)(input)

    return yield* detail(decoded, yield* requireRecall(decoded.tenantId, decoded.recallId))
  })

  /** Why a contact cannot be recorded, if it cannot. */
  const contactProblem = Effect.fnUntraced(function* (
    contact: Schema.Schema.Type<typeof RecordRecallContactInput>,
    { legalEntityId }: RecallRow,
  ) {
    const { tenantId, recallId, partyId, kind, note, answers = [] } = contact

    if (kind === "notified" && answers.length > 0) return "not_an_answer"

    if (kind === "answered" && answers.length === 0 && note === undefined) return "nothing_said"

    const recalled = new Set((yield* lotsOf(tenantId, [recallId])).map(lotKey))

    if (answers.some((answer) => !recalled.has(lotKey(answer)))) return "unknown_lot"

    const known = yield* parties.resolve(tenantId, [partyId], { legalEntityId })

    return known.length === 0 ? "unknown_party" : undefined
  })

  const recordContact = Effect.fn("RecallService.recordContact")(function* (
    input: Schema.Codec.Encoded<typeof RecordRecallContactInput>,
  ) {
    const decoded = yield* authorized(
      RecordRecallContactInput,
      QualityCapabilities.recallManage,
    )(input)

    const { principal, tenantId, recallId, contactId, answers = [] } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const recall = yield* lockOpen(tenantId, recallId)
        const problem = yield* contactProblem(decoded, recall)

        if (problem !== undefined) {
          return yield* Effect.fail(
            new RecallContactRefused({ tenantId, recallId, reason: problem }),
          )
        }

        const added = yield* database.query(
          (db) =>
            db
              .insert(recallContacts)
              .values({
                id: contactId,
                tenantId,
                recallId,
                partyId: decoded.partyId,
                kind: decoded.kind,
                method: decoded.method,
                person: decoded.person,
                happenedOn: decoded.happenedOn,
                note: decoded.note ?? null,
                recordedBy: principal.userAccountId,
              })
              .onConflictDoNothing()
              .returning({ id: recallContacts.id }),
          "quality.recall.record_contact",
        )

        if (added.length > 0 && answers.length > 0) {
          yield* database.query(
            (db) =>
              db
                .insert(recallAnswers)
                .values(answers.map((answer) => ({ ...answer, tenantId, recallId, contactId }))),
            "quality.recall.record_answers",
          )
        }

        const recorded = (yield* contactsOf(tenantId, recallId)).find(({ id }) => id === contactId)

        // The id belongs to a contact of another recall.
        return recorded === undefined
          ? yield* Effect.fail(new RecallNotFound({ tenantId, recallId }))
          : recorded
      }),
      "quality.recall.record_contact.atomic",
    )
  })

  const close = Effect.fn("RecallService.close")(function* (
    input: Schema.Codec.Encoded<typeof CloseRecallInput>,
  ) {
    const decoded = yield* authorized(CloseRecallInput, QualityCapabilities.recallManage)(input)
    const { principal, tenantId, recallId, note } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const { report } = yield* detail(decoded, yield* lockOpen(tenantId, recallId))

        if (!report.complete && note === undefined) {
          return yield* Effect.fail(new RecallStillOpen({ tenantId, recallId }))
        }

        const [closed] = yield* database.query(
          (db) =>
            db
              .update(recalls)
              .set({
                closedAt: new Date(),
                closedBy: principal.userAccountId,
                closingNote: note ?? null,
                closingReport: report,
              })
              .where(and(eq(recalls.tenantId, tenantId), eq(recalls.id, recallId)))
              .returning(),
          "quality.recall.close",
        )

        return yield* detail(decoded, closed!)
      }),
      "quality.recall.close.atomic",
    )
  })

  return { open, addLots, list, get, recordContact, close } satisfies RecallService
})

export const RecallsLive = Layer.effect(RecallService, makeRecallService)
