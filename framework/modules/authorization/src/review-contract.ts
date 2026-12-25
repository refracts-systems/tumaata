import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  type DatabaseFailure,
  InstantString,
  TrimmedText,
  Uuid,
} from "../../../foundation/mod.ts"
import { Principal } from "../../auth/mod.ts"
import type { AccessReviewNotFound, AccessReviewRefused, AuthorizationDenied } from "./errors.ts"

const ScopedInput = { principal: Principal, tenantId: Uuid }

/** A look at who has which access, taken when it was opened (ADR-0199). */
export const AccessReview = Schema.Struct({
  id: Uuid,
  /** The last day (UTC) for the managers. */
  dueOn: CalendarDate,
  openedBy: Schema.String,
  openedAt: InstantString,
  closedAt: Schema.NullOr(InstantString),
  items: Schema.Struct({
    total: Schema.Int,
    kept: Schema.Int,
    removed: Schema.Int,
    /** No final answer yet, whether or not the review can still get one. */
    unanswered: Schema.Int,
  }),
})

export type AccessReview = Schema.Schema.Type<typeof AccessReview>

export const AccessReviews = Schema.Struct({
  reviews: Schema.Array(AccessReview),
  /** The day (UTC) the next one is due; null while none was ever opened. */
  nextOn: Schema.NullOr(CalendarDate),
})

export type AccessReviews = Schema.Schema.Type<typeof AccessReviews>

/** `ask` hands the item to an administrator with a question; the other two are final. */
export const AccessReviewAnswer = Schema.Literals(["keep", "remove", "ask"])

/**
 * One way a person had access. `not_reviewed` is an item nobody decided by the last day: the access
 * stays, and it is never shown as kept (ADR-0199 decision 5).
 */
export const AccessReviewItem = Schema.Struct({
  id: Uuid,
  reviewId: Uuid,
  userAccountId: Uuid,
  source: Schema.Literals(["role", "team", "direct"]),
  /** The role or the team by its name now; null for direct grants. */
  sourceName: Schema.NullOr(Schema.String),
  /** The one legal entity it covers; null for the whole tenant, and for a team. */
  legalEntityId: Schema.NullOr(Uuid),
  /** The one warehouse of that entity it covers; null for all of it. */
  warehouseId: Schema.NullOr(Uuid),
  /** The last day of the grant or of the team membership, when it has one. */
  validTo: Schema.NullOr(CalendarDate),
  /** What it gave when the review was opened. */
  capabilities: Schema.Array(Schema.String),
  /**
   * The last day (UTC) the person used anything it gives; null when they did not since `usesKnownSince`.
   * Somebody who has the same capability in two ways used both (ADR-0225).
   */
  lastUsedOn: Schema.NullOr(CalendarDate),
  /** What it gives that the person did not use since then. */
  unused: Schema.Array(Schema.String),
  /** The day from which uses are known for this tenant; null while there are none. */
  usesKnownSince: Schema.NullOr(CalendarDate),
  /** The duty rules it takes part in breaking now, and whether an exception covers each. */
  conflicts: Schema.Array(Schema.Struct({ ruleId: Uuid, open: Schema.Boolean })),
  /** The person's manager then; null when an administrator answers. */
  reviewerId: Schema.NullOr(Uuid),
  state: Schema.Literals(["waiting", "asked", "kept", "removed", "not_reviewed"]),
  answers: Schema.Array(
    Schema.Struct({
      answer: AccessReviewAnswer,
      note: Schema.NullOr(Schema.String),
      answeredBy: Uuid,
      answeredAt: InstantString,
    }),
  ),
})

export type AccessReviewItem = Schema.Schema.Type<typeof AccessReviewItem>

export const OpenAccessReviewPayload = Schema.Struct({ dueOn: CalendarDate })

const answerFields = {
  answer: AccessReviewAnswer,
  note: Schema.optionalKey(TrimmedText(1000)),
}

const asksSomething = Schema.makeFilter(
  (input: { readonly answer: string; readonly note?: string }) =>
    input.answer !== "ask" || input.note !== undefined,
  { expected: "a note with the question" },
)

export const AnswerAccessReviewPayload = Schema.Struct(answerFields).check(asksSomething)

export const ReviewScopeInput = Schema.Struct(ScopedInput)

export const OpenAccessReviewInput = Schema.Struct({
  ...ScopedInput,
  ...OpenAccessReviewPayload.fields,
})

export const AccessReviewInput = Schema.Struct({ ...ScopedInput, reviewId: Uuid })

export const AnswerAccessReviewInput = Schema.Struct({
  ...ScopedInput,
  itemId: Uuid,
  ...answerFields,
}).check(asksSomething)

/** The managers of a tenant's members. The module that owns managers answers it (ADR-0174). */
export interface MemberManagers {
  readonly managersIn: (
    tenantId: string,
  ) => Effect.Effect<ReadonlyMap<string, string>, DatabaseFailure>
}

export const MemberManagers = Context.Service<MemberManagers>("tumaata/MemberManagers")

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

/**
 * Asks a manager about access that exists. An answer changes nothing but the access it removes, and
 * no answer removes nothing.
 */
export interface AccessReviewService {
  /** Lists every access of the active members now. Needs the open capability, like `close`. */
  readonly open: (
    input: Schema.Codec.Encoded<typeof OpenAccessReviewInput>,
  ) => Effect.Effect<AccessReview, AccessReviewRefused | CommonFailure>
  /** Ends it early or late; what is unanswered stays not reviewed. */
  readonly close: (
    input: Schema.Codec.Encoded<typeof AccessReviewInput>,
  ) => Effect.Effect<AccessReview, AccessReviewNotFound | AccessReviewRefused | CommonFailure>
  /** The newest first. Needs the decide capability, like `items`. */
  readonly list: (
    input: Schema.Codec.Encoded<typeof ReviewScopeInput>,
  ) => Effect.Effect<AccessReviews, CommonFailure>
  readonly items: (
    input: Schema.Codec.Encoded<typeof AccessReviewInput>,
  ) => Effect.Effect<ReadonlyArray<AccessReviewItem>, AccessReviewNotFound | CommonFailure>
  /** What the open review still asks this person as a manager. Needs no capability. */
  readonly mine: (
    input: Schema.Codec.Encoded<typeof ReviewScopeInput>,
  ) => Effect.Effect<ReadonlyArray<AccessReviewItem>, DatabaseFailure | Schema.SchemaError>
  /**
   * The manager answers until the last day. A holder of the decide capability answers an item without
   * a manager who can, one that was asked, and any item after the last day. Nobody answers about
   * themselves. `remove` ends the access at once.
   */
  readonly answer: (
    input: Schema.Codec.Encoded<typeof AnswerAccessReviewInput>,
  ) => Effect.Effect<AccessReviewItem, AccessReviewNotFound | AccessReviewRefused | CommonFailure>
}

export const AccessReviewService = Context.Service<AccessReviewService>(
  "tumaata/AccessReviewService",
)
