import { and, asc, desc, eq, exists, isNull, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { noteReaders, restrictedNotes } from "../db/schema.ts"
import type { DatabaseService } from "../../../framework/foundation/mod.ts"
import {
  type AuthorizationService,
  scopedCommand,
} from "../../../framework/modules/authorization/mod.ts"
import { GovernanceCapabilities } from "./capabilities.ts"
import {
  ListNotesInput,
  NoteInput,
  NoteReaderInput,
  type NoteSummary,
  type RestrictedNote,
  WriteNoteInput,
} from "./contract.ts"
import { NoteAuthorStays, NoteReaderNotMember, RestrictedNoteNotFound } from "./errors.ts"
import type { ReadLog } from "./read-log.ts"

type NoteRow = typeof restrictedNotes.$inferSelect

type ReaderRow = typeof noteReaders.$inferSelect

const toSummary = (row: NoteRow): NoteSummary => ({
  id: row.id,
  tenantId: row.tenantId,
  title: row.title,
  author: row.author,
  subjectType: row.subjectType,
  subjectId: row.subjectId,
  createdAt: row.createdAt.toISOString(),
})

const isOn = (readers: ReadonlyArray<ReaderRow>, person: string) =>
  readers.some((reader) => reader.userAccountId === person && reader.removedAt === null)

/** Notes that only the people on their list may open (ADR-0134 decisions 3 to 5). */
export const makeNotes = (
  database: DatabaseService,
  authorization: AuthorizationService,
  reads: ReadLog,
) => {
  const authorized = scopedCommand(authorization)

  const requireMembers = Effect.fnUntraced(function* (
    tenantId: string,
    people: ReadonlyArray<string>,
  ) {
    if (people.length === 0) return

    const members = yield* authorization.listMembers({
      tenantId,
      status: "active",
      userAccountIds: [...people],
    })

    const known = new Set(members.map((member) => member.userAccountId))
    const userAccountIds = people.filter((person) => !known.has(person))

    if (userAccountIds.length > 0) {
      return yield* Effect.fail(new NoteReaderNotMember({ tenantId, userAccountIds }))
    }
  })

  /** A note with everyone who is or was on its list; locked when the list is about to change. */
  const find = Effect.fnUntraced(function* (tenantId: string, noteId: string, lock: boolean) {
    const [note] = yield* database.query((db) => {
      const base = db
        .select()
        .from(restrictedNotes)
        .where(and(eq(restrictedNotes.tenantId, tenantId), eq(restrictedNotes.id, noteId)))

      return lock ? base.for("update") : base
    }, "governance.note.get")

    if (note === undefined) return undefined

    const readers = yield* database.query(
      (db) =>
        db
          .select()
          .from(noteReaders)
          .where(and(eq(noteReaders.tenantId, tenantId), eq(noteReaders.noteId, noteId)))
          .orderBy(asc(noteReaders.addedAt), asc(noteReaders.id)),
      "governance.note.readers",
    )

    return { note, readers }
  })

  const writeNote = Effect.fn("GovernanceService.writeNote")(function* (
    input: Schema.Codec.Encoded<typeof WriteNoteInput>,
  ) {
    const { principal, tenantId, readers, ...text } = yield* authorized(
      WriteNoteInput,
      GovernanceCapabilities.noteWrite,
    )(input)

    const author = principal.userAccountId
    const others = [...new Set(readers)].filter((person) => person !== author)
    yield* requireMembers(tenantId, others)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const [note] = yield* database.query(
          (db) =>
            db
              .insert(restrictedNotes)
              .values({ tenantId, author, ...text })
              .returning(),
          "governance.note.write",
        )

        yield* database.query(
          (db) =>
            db.insert(noteReaders).values(
              [author, ...others].map((userAccountId) => ({
                tenantId,
                noteId: note!.id,
                userAccountId,
                addedBy: author,
              })),
            ),
          "governance.note.write_readers",
        )

        return toSummary(note!)
      }),
      "governance.note.write.atomic",
    )
  })

  const readNote = Effect.fn("GovernanceService.readNote")(function* (
    input: Schema.Codec.Encoded<typeof NoteInput>,
  ) {
    const { principal, tenantId, noteId } = yield* Schema.decodeUnknownEffect(NoteInput)(input)
    const reader = principal.userAccountId

    const denied = yield* authorization
      .authorize({ principal, tenantId, capability: GovernanceCapabilities.noteRead })
      .pipe(
        Effect.as(null),
        Effect.catchTag("AuthorizationDenied", (refusal) => Effect.succeed(refusal)),
      )

    const opened = yield* database.withTransaction(
      Effect.gen(function* () {
        const found = yield* find(tenantId, noteId, false)

        if (found === undefined) return undefined

        const allowed = denied === null && isOn(found.readers, reader)

        yield* reads.record({
          tenantId,
          reader,
          target: "note",
          targetId: noteId,
          outcome: allowed ? "read" : "denied",
        })

        return allowed ? found : undefined
      }),
      "governance.note.read.atomic",
    )

    // Refused after the transaction, so the refusal stays in the log.
    if (denied !== null) return yield* Effect.fail(denied)

    if (opened === undefined) {
      return yield* Effect.fail(new RestrictedNoteNotFound({ tenantId, noteId }))
    }

    return {
      ...toSummary(opened.note),
      body: opened.note.body,
      readers: opened.readers.map((row) => ({
        userAccountId: row.userAccountId,
        addedBy: row.addedBy,
        addedAt: row.addedAt.toISOString(),
        removedBy: row.removedBy,
        removedAt: row.removedAt?.toISOString() ?? null,
      })),
    } satisfies RestrictedNote
  })

  const listNotes = Effect.fn("GovernanceService.listNotes")(function* (
    input: Schema.Codec.Encoded<typeof ListNotesInput>,
  ) {
    const { principal, tenantId, limit } = yield* authorized(
      ListNotesInput,
      GovernanceCapabilities.noteRead,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(restrictedNotes)
          .where(
            and(
              eq(restrictedNotes.tenantId, tenantId),
              exists(
                db
                  .select({ on: sql`1` })
                  .from(noteReaders)
                  .where(
                    and(
                      eq(noteReaders.tenantId, restrictedNotes.tenantId),
                      eq(noteReaders.noteId, restrictedNotes.id),
                      eq(noteReaders.userAccountId, principal.userAccountId),
                      isNull(noteReaders.removedAt),
                    ),
                  ),
              ),
            ),
          )
          .orderBy(desc(restrictedNotes.createdAt), desc(restrictedNotes.id))
          .limit(limit ?? 50),
      "governance.note.list",
    )

    return rows.map(toSummary)
  })

  /** The locked note, for someone on its list who may change it. */
  const changeable = Effect.fnUntraced(function* ({
    principal,
    tenantId,
    noteId,
  }: Schema.Schema.Type<typeof NoteReaderInput>) {
    const found = yield* find(tenantId, noteId, true)

    return found !== undefined && isOn(found.readers, principal.userAccountId)
      ? found
      : yield* Effect.fail(new RestrictedNoteNotFound({ tenantId, noteId }))
  })

  const addNoteReader = Effect.fn("GovernanceService.addNoteReader")(function* (
    input: Schema.Codec.Encoded<typeof NoteReaderInput>,
  ) {
    const decoded = yield* authorized(NoteReaderInput, GovernanceCapabilities.noteWrite)(input)
    const { principal, tenantId, noteId, userAccountId } = decoded

    yield* database.withTransaction(
      Effect.gen(function* () {
        const { readers } = yield* changeable(decoded)

        if (isOn(readers, userAccountId)) return

        yield* requireMembers(tenantId, [userAccountId])
        yield* database.query(
          (db) =>
            db
              .insert(noteReaders)
              .values({ tenantId, noteId, userAccountId, addedBy: principal.userAccountId }),
          "governance.note.add_reader",
        )
      }),
      "governance.note.add_reader.atomic",
    )
  })

  const removeNoteReader = Effect.fn("GovernanceService.removeNoteReader")(function* (
    input: Schema.Codec.Encoded<typeof NoteReaderInput>,
  ) {
    const decoded = yield* authorized(NoteReaderInput, GovernanceCapabilities.noteWrite)(input)
    const { principal, tenantId, noteId, userAccountId } = decoded

    yield* database.withTransaction(
      Effect.gen(function* () {
        const { note } = yield* changeable(decoded)

        if (note.author === userAccountId) {
          return yield* Effect.fail(new NoteAuthorStays({ tenantId, noteId }))
        }

        yield* database.query(
          (db) =>
            db
              .update(noteReaders)
              .set({ removedBy: principal.userAccountId, removedAt: sql`now()` })
              .where(
                and(
                  eq(noteReaders.tenantId, tenantId),
                  eq(noteReaders.noteId, noteId),
                  eq(noteReaders.userAccountId, userAccountId),
                  isNull(noteReaders.removedAt),
                ),
              ),
          "governance.note.remove_reader",
        )
      }),
      "governance.note.remove_reader.atomic",
    )
  })

  return { writeNote, readNote, listNotes, addNoteReader, removeNoteReader }
}
