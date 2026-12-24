import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { runExtensionMigrations } from "../../erp/runtime/migrator/extensions.ts"
import { GovernanceCapabilities, GovernanceService } from "../../extensions/governance/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

/** Runs an effect and gives the tag it is refused with, or null when it is done. */
const refusal = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// ADR-0134. [GOV-AUTH-1] [GOV-DEC-1] [GOV-NOTE-1] [GOV-READ-1] [GOV-MIG-1]
it.effect.skipIf(databaseUrl === undefined)(
  "keeps board decisions, notes for a few, and a log of every reading",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, tenantId, people, allow, as } = yield* accessFixture(client, [
          "secretary",
          "director",
          "counsel",
          "auditor",
          "stranger",
        ])

        const before = yield* Effect.promise(
          () => client`select 1 from pg_namespace where nspname = 'governance'`,
        )

        assert.lengthOf(before, 0)
        yield* runExtensionMigrations(client)

        const journal = yield* Effect.promise(
          () => client`select name from system.extension_migrations_governance`,
        )

        assert.lengthOf(journal, 1)

        const { decisionDecide, decisionRead, decisionRequest, noteRead, noteWrite, auditRead } =
          GovernanceCapabilities

        yield* allow(people.secretary, [decisionRequest, decisionRead, noteRead, noteWrite])
        yield* allow(people.director, [decisionDecide, decisionRead, noteRead, noteWrite])
        yield* allow(people.counsel, [noteRead])
        yield* allow(people.auditor, [auditRead, noteRead])

        const secretary = as(people.secretary)
        const director = as(people.director)
        const counsel = as(people.counsel)
        const auditor = as(people.auditor)
        const stranger = as(people.stranger)

        const entity = (name: string) =>
          Effect.promise(() => seedLegalEntity(client, tenantId, name)).pipe(
            Effect.map(({ legalEntityId }) => legalEntityId),
          )

        const legalEntityId = yield* entity("PT Induk")
        const otherEntityId = yield* entity("PT Anak")

        const refusedByDatabase = (edit: () => ReturnType<typeof client>, message: RegExp) =>
          Effect.tryPromise({ try: () => edit(), catch: String }).pipe(
            Effect.flip,
            Effect.map((error) => {
              assert.match(error, message)
            }),
          )

        yield* Effect.gen(function* () {
          const governance = yield* GovernanceService

          // ---- Decisions: numbered, decided once, corrected by a new record.
          const text = {
            title: "Buka cabang Medan",
            request: "Setujui sewa lima tahun",
            reason: "Permintaan naik dua tahun berturut-turut",
            ifApproved: "Kontrak ditandatangani bulan depan",
            ifRejected: "Medan tetap dilayani dari Pekanbaru",
          }

          const ask = (more: { readonly supersedesId?: string; readonly legalEntityId?: string }) =>
            governance.requestDecision({ ...secretary, legalEntityId, ...text, ...more })

          const asked = yield* ask({})

          assert.match(asked.number, /^KEP\//)
          assert.strictEqual(asked.status, "requested")

          const decisionId = asked.id

          for (const effect of [
            governance.requestDecision({ ...director, legalEntityId, ...text }),
            governance.decide({ ...secretary, decisionId, decision: "approve" }),
            governance.listDecisions(stranger),
            governance.writeNote({ ...counsel, title: "x", body: "x", readers: [] }),
            governance.listReads(director),
          ]) {
            assert.strictEqual(
              yield* refusal<unknown, { readonly _tag: string }>(effect),
              "AuthorizationDenied",
            )
          }

          assert.strictEqual(
            yield* refusal(ask({ supersedesId: decisionId })),
            "DecisionNotSupersedable",
          )

          const decided = yield* governance.decide({ ...director, decisionId, decision: "approve" })

          assert.deepStrictEqual([decided.status, decided.closedBy], ["approved", people.director])
          assert.strictEqual(
            yield* refusal(governance.decide({ ...director, decisionId, decision: "reject" })),
            "DecisionRecordClosed",
          )
          assert.strictEqual(
            yield* refusal(governance.withdrawDecision({ ...secretary, decisionId })),
            "DecisionRecordClosed",
          )
          assert.strictEqual(
            yield* refusal(ask({ supersedesId: decisionId, legalEntityId: otherEntityId })),
            "DecisionNotSupersedable",
          )

          const correction = yield* ask({ supersedesId: decisionId })

          assert.strictEqual(correction.supersedesId, decisionId)
          yield* refusedByDatabase(
            () =>
              client`update governance.decision_records set request = 'x' where id = ${correction.id}`,
            /fixed once requested/,
          )
          yield* refusedByDatabase(
            () =>
              client`update governance.decision_records set status = 'rejected' where id = ${decisionId}`,
            /final once closed/,
          )
          assert.strictEqual(
            (yield* governance.withdrawDecision({ ...secretary, decisionId: correction.id }))
              .status,
            "withdrawn",
          )
          assert.lengthOf(yield* governance.listDecisions({ ...director, status: "approved" }), 1)

          assert.strictEqual(
            (yield* governance.readDecision({ ...director, decisionId })).ifRejected,
            text.ifRejected,
          )
          assert.strictEqual(
            yield* refusal(governance.readDecision({ ...stranger, decisionId })),
            "AuthorizationDenied",
          )

          // ---- Notes: the list decides, whatever a person's capabilities are.
          assert.strictEqual(
            yield* refusal(
              governance.writeNote({ ...director, title: "x", body: "x", readers: ["nobody"] }),
            ),
            "NoteReaderNotMember",
          )

          const note = yield* governance.writeNote({
            ...director,
            title: "Laporan pelanggaran",
            body: "Isi yang sangat terbatas",
            readers: [people.counsel],
            subjectType: "governance.decision",
            subjectId: decisionId,
          })

          const noteId = note.id
          const open = (who: typeof director) => governance.readNote({ ...who, noteId })

          const change = (who: typeof director, userAccountId: string) => ({
            ...who,
            noteId,
            userAccountId,
          })

          assert.strictEqual((yield* open(counsel)).body, "Isi yang sangat terbatas")

          // The auditor and the secretary may open notes, but this one does not exist for them.
          assert.deepStrictEqual(
            [
              yield* refusal(open(secretary)),
              yield* refusal(open(auditor)),
              yield* refusal(governance.readNote({ ...auditor, noteId: uuidv7() })),
              yield* refusal(governance.addNoteReader(change(secretary, people.secretary))),
              yield* refusal(open(stranger)),
            ],
            [
              "RestrictedNoteNotFound",
              "RestrictedNoteNotFound",
              "RestrictedNoteNotFound",
              "RestrictedNoteNotFound",
              "AuthorizationDenied",
            ],
          )
          assert.lengthOf(yield* governance.listNotes(secretary), 0)
          assert.deepStrictEqual(
            (yield* governance.listNotes(counsel)).map(({ id }) => id),
            [noteId],
          )

          assert.strictEqual(
            yield* refusal(governance.removeNoteReader(change(director, people.director))),
            "NoteAuthorStays",
          )
          yield* governance.removeNoteReader(change(director, people.counsel))
          assert.strictEqual(yield* refusal(open(counsel)), "RestrictedNoteNotFound")
          yield* governance.addNoteReader(change(director, people.counsel))

          assert.deepStrictEqual(
            (yield* open(counsel)).readers.map(({ userAccountId, removedBy }) => [
              userAccountId,
              removedBy,
            ]),
            [
              [people.director, null],
              [people.counsel, people.director],
              [people.counsel, null],
            ],
          )

          // ---- The log: every opening in order, its own reading included.
          const entries = (yield* governance.listReads({ ...auditor, targetId: noteId }))
            .map(({ reader, outcome }) => [reader, outcome])
            .toReversed()

          assert.deepStrictEqual(entries, [
            [people.counsel, "read"],
            [people.secretary, "denied"],
            [people.auditor, "denied"],
            [people.stranger, "denied"],
            [people.counsel, "denied"],
            [people.counsel, "read"],
          ])

          const all = yield* governance.listReads(auditor)

          assert.deepStrictEqual([all[0]?.target, all[0]?.reader], ["read_log", people.auditor])
          assert.lengthOf(
            all.filter(({ target }) => target === "decision"),
            2,
          )

          for (const edit of [
            () => client`update governance.read_log set reader = 'x'`,
            () => client`delete from governance.read_log`,
            () => client`truncate governance.read_log`,
            () => client`update governance.restricted_notes set body = 'x'`,
            () => client`delete from governance.note_readers`,
            () => client`delete from governance.decision_records`,
          ]) {
            yield* refusedByDatabase(edit, /kept as written/)
          }

          yield* refusedByDatabase(
            () => client`update governance.note_readers set user_account_id = 'x'`,
            /kept as written/,
          )
        }).pipe(Effect.provide(erpChainLayers(client, [], authorization)))
      }),
    ),
  { timeout: 300_000 },
)
