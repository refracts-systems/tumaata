import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  type DatabaseFailure,
  InstantString,
  TrimmedText,
  Uuid,
} from "../../../framework/foundation/mod.ts"
import { Principal } from "../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../framework/modules/authorization/mod.ts"
import type {
  DecisionNotSupersedable,
  DecisionRecordClosed,
  DecisionRecordNotFound,
  NoteAuthorStays,
  NoteReaderNotMember,
  RestrictedNoteNotFound,
} from "./errors.ts"

const ScopedInput = { principal: Principal, tenantId: Uuid }
const PersonId = Schema.String.check(Schema.isPattern(/\S/))
const Limit = Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 })))

export const DecisionStatus = Schema.Literals(["requested", "approved", "rejected", "withdrawn"])

/** What a list shows of a decision record; the text is in the record, whose opening is logged. */
export const DecisionSummary = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  legalEntityId: Uuid,
  number: Schema.String,
  title: Schema.String,
  status: DecisionStatus,
  requestedBy: Schema.String,
  requestedAt: InstantString,
  /** Who decided it, or withdrew it. */
  closedBy: Schema.NullOr(Schema.String),
  closedAt: Schema.NullOr(InstantString),
  /** The record this one corrects. */
  supersedesId: Schema.NullOr(Uuid),
})

export type DecisionSummary = Schema.Schema.Type<typeof DecisionSummary>

const DecisionText = {
  request: TrimmedText(10_000),
  reason: TrimmedText(10_000),
  ifApproved: TrimmedText(10_000),
  ifRejected: TrimmedText(10_000),
}

export const DecisionRecord = Schema.Struct({ ...DecisionSummary.fields, ...DecisionText })

export type DecisionRecord = Schema.Schema.Type<typeof DecisionRecord>

export const RequestDecisionInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  title: TrimmedText(200),
  ...DecisionText,
  supersedesId: Schema.optionalKey(Uuid),
})

export const DecisionInput = Schema.Struct({ ...ScopedInput, decisionId: Uuid })

export const DecideInput = Schema.Struct({
  ...ScopedInput,
  decisionId: Uuid,
  decision: Schema.Literals(["approve", "reject"]),
})

export const ListDecisionsInput = Schema.Struct({
  ...ScopedInput,
  status: Schema.optionalKey(DecisionStatus),
  limit: Limit,
})

/** What someone on the list sees before they open the note. */
export const NoteSummary = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  title: Schema.String,
  author: Schema.String,
  subjectType: Schema.NullOr(Schema.String),
  subjectId: Schema.NullOr(Uuid),
  createdAt: InstantString,
})

export type NoteSummary = Schema.Schema.Type<typeof NoteSummary>

/** One stay on a note's list, with who changed the list and when. */
export const NoteReader = Schema.Struct({
  userAccountId: Schema.String,
  addedBy: Schema.String,
  addedAt: InstantString,
  removedBy: Schema.NullOr(Schema.String),
  removedAt: Schema.NullOr(InstantString),
})

export const RestrictedNote = Schema.Struct({
  ...NoteSummary.fields,
  body: Schema.String,
  /** Everyone who is or was on the list, oldest first. */
  readers: Schema.Array(NoteReader),
})

export type RestrictedNote = Schema.Schema.Type<typeof RestrictedNote>

export const WriteNoteInput = Schema.Struct({
  ...ScopedInput,
  title: TrimmedText(200),
  body: TrimmedText(20_000),
  /** Who may read it besides the author. */
  readers: Schema.Array(PersonId).check(Schema.isMaxLength(50)),
  subjectType: Schema.optionalKey(TrimmedText(100)),
  subjectId: Schema.optionalKey(Uuid),
}).check(
  Schema.makeFilter(
    ({ subjectType, subjectId }) => (subjectType === undefined) === (subjectId === undefined),
    { message: "Give the type and the id of the subject together" },
  ),
)

export const NoteInput = Schema.Struct({ ...ScopedInput, noteId: Uuid })

export const NoteReaderInput = Schema.Struct({
  ...ScopedInput,
  noteId: Uuid,
  userAccountId: PersonId,
})

export const ListNotesInput = Schema.Struct({ ...ScopedInput, limit: Limit })

export const ReadLogEntry = Schema.Struct({
  id: Uuid,
  reader: Schema.String,
  target: Schema.Literals(["note", "decision", "read_log"]),
  targetId: Schema.NullOr(Uuid),
  outcome: Schema.Literals(["read", "denied"]),
  occurredAt: InstantString,
})

export type ReadLogEntry = Schema.Schema.Type<typeof ReadLogEntry>

export const ReadLogInput = Schema.Struct({
  ...ScopedInput,
  targetId: Schema.optionalKey(Uuid),
  limit: Limit,
})

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

type NoteFailure = RestrictedNoteNotFound | CommonFailure

/** Only `readDecision` and `readNote` return a text, so that no text is read without a log row. */
export interface GovernanceService {
  /** Asks for a decision; the text is fixed from here on. */
  readonly requestDecision: (
    input: Schema.Codec.Encoded<typeof RequestDecisionInput>,
  ) => Effect.Effect<DecisionSummary, DecisionNotSupersedable | CommonFailure>
  readonly decide: (
    input: Schema.Codec.Encoded<typeof DecideInput>,
  ) => Effect.Effect<DecisionSummary, DecisionRecordNotFound | DecisionRecordClosed | CommonFailure>
  /** The requester takes back a request nobody decided yet. */
  readonly withdrawDecision: (
    input: Schema.Codec.Encoded<typeof DecisionInput>,
  ) => Effect.Effect<DecisionSummary, DecisionRecordNotFound | DecisionRecordClosed | CommonFailure>
  /** Opens a record; the read is logged. */
  readonly readDecision: (
    input: Schema.Codec.Encoded<typeof DecisionInput>,
  ) => Effect.Effect<DecisionRecord, DecisionRecordNotFound | CommonFailure>
  readonly listDecisions: (
    input: Schema.Codec.Encoded<typeof ListDecisionsInput>,
  ) => Effect.Effect<ReadonlyArray<DecisionSummary>, CommonFailure>
  readonly writeNote: (
    input: Schema.Codec.Encoded<typeof WriteNoteInput>,
  ) => Effect.Effect<NoteSummary, NoteReaderNotMember | CommonFailure>
  /** Opens a note for someone on its list; the read, or the refusal, is logged. */
  readonly readNote: (
    input: Schema.Codec.Encoded<typeof NoteInput>,
  ) => Effect.Effect<RestrictedNote, NoteFailure>
  /** The notes whose list the caller is on. */
  readonly listNotes: (
    input: Schema.Codec.Encoded<typeof ListNotesInput>,
  ) => Effect.Effect<ReadonlyArray<NoteSummary>, CommonFailure>
  readonly addNoteReader: (
    input: Schema.Codec.Encoded<typeof NoteReaderInput>,
  ) => Effect.Effect<void, NoteReaderNotMember | NoteFailure>
  readonly removeNoteReader: (
    input: Schema.Codec.Encoded<typeof NoteReaderInput>,
  ) => Effect.Effect<void, NoteAuthorStays | NoteFailure>
  /** Who opened what, newest first; reading it is logged too. */
  readonly listReads: (
    input: Schema.Codec.Encoded<typeof ReadLogInput>,
  ) => Effect.Effect<ReadonlyArray<ReadLogEntry>, CommonFailure>
}

export const GovernanceService = Context.Service<GovernanceService>("tumaata/GovernanceService")
