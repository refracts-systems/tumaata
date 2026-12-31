import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { hashJson } from "../document-rendering/mod.ts"

/** How often a draft was written, counted from 1 (ADR-0293). */
export const DraftRevision = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 2_147_483_646 }),
)

/** One write of a draft: the revision its writer had read, 0 for a new one, and what it says. */
export interface DraftWrite {
  readonly revision: number
  readonly hash: string
}

/**
 * What to do with a write of a draft that is stored. It is applied to the revision its writer read. The
 * same write sent again is answered with the draft. Anything else would undo what somebody else wrote.
 */
export const decideDraftWrite = (
  stored: { readonly revision: number; readonly hash: string | null },
  asked: DraftWrite,
): "apply" | "repeated" | "changed" =>
  stored.revision === asked.revision
    ? "apply"
    : stored.revision === asked.revision + 1 && stored.hash === asked.hash
      ? "repeated"
      : "changed"

/** Identifies a write by who made it and what it says, without the day and the session. */
export const hashDraftWrite = (
  writtenBy: string,
  content: Schema.Codec.Encoded<typeof Schema.Json>,
) => hashJson({ writtenBy, content }).pipe(Effect.orDie)

/** Everybody who wrote a document, for the approval that none of them may give (ADR-0195). */
export const draftWriters = (draft: {
  readonly createdBy: string | null
  readonly changedBy: ReadonlyArray<string>
}) => [...new Set([...(draft.createdBy === null ? [] : [draft.createdBy]), ...draft.changedBy])]

/** The people who changed a draft, with one more. */
export const alsoChangedBy = (changedBy: ReadonlyArray<string>, writtenBy: string) => [
  ...new Set([...changedBy, writtenBy]),
]
