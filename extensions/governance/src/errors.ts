import * as Schema from "effect/Schema"

const Uuid = Schema.String.check(Schema.isUUID())

export class DecisionRecordNotFound extends Schema.TaggedError<DecisionRecordNotFound>()(
  "DecisionRecordNotFound",
  { tenantId: Uuid, decisionId: Uuid },
) {}

/** A record that was decided or withdrawn is final; a correction is a new record. */
export class DecisionRecordClosed extends Schema.TaggedError<DecisionRecordClosed>()(
  "DecisionRecordClosed",
  {
    tenantId: Uuid,
    decisionId: Uuid,
    status: Schema.Literals(["approved", "rejected", "withdrawn"]),
  },
) {}

/** Only a decided record of the same legal entity can be corrected by a new one. */
export class DecisionNotSupersedable extends Schema.TaggedError<DecisionNotSupersedable>()(
  "DecisionNotSupersedable",
  { tenantId: Uuid, supersedesId: Uuid },
) {}

/** The note does not exist, or the caller is not on its list; the two are not told apart. */
export class RestrictedNoteNotFound extends Schema.TaggedError<RestrictedNoteNotFound>()(
  "RestrictedNoteNotFound",
  { tenantId: Uuid, noteId: Uuid },
) {}

/** Someone on the list has to be an active member of the tenant. */
export class NoteReaderNotMember extends Schema.TaggedError<NoteReaderNotMember>()(
  "NoteReaderNotMember",
  { tenantId: Uuid, userAccountIds: Schema.Array(Schema.String) },
) {}

/** The author stays on the list of their note. */
export class NoteAuthorStays extends Schema.TaggedError<NoteAuthorStays>()("NoteAuthorStays", {
  tenantId: Uuid,
  noteId: Uuid,
}) {}
