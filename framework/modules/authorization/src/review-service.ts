import { and, desc, eq, isNull, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import {
  accessReviewAnswers,
  accessReviewItems,
  accessReviews,
  tenantMemberships,
} from "../../../../db/schema/authorization.ts"
import { Database, isDatabaseConstraint } from "../../../foundation/mod.ts"
import { readAccessPolicy } from "./access-policy.ts"
import { AuthorizationCapabilities } from "./capabilities.ts"
import { AuthorizationService } from "./contract.ts"
import { lockAccess } from "./duty-conflicts.ts"
import { AccessReviewNotFound, AccessReviewRefused } from "./errors.ts"
import {
  type AccessReview,
  AccessReviewInput,
  type AccessReviewItem,
  AccessReviewService,
  AnswerAccessReviewInput,
  MemberManagers,
  OpenAccessReviewInput,
  ReviewScopeInput,
} from "./review-contract.ts"
import { endAccess, hasAdministrator, readAccessNow, readReviewItems } from "./review-store.ts"
import { requireNotPast } from "./recipients.ts"
import { scopedCommand } from "./scoped-command.ts"

const isFinal = ({ state }: AccessReviewItem) => state === "kept" || state === "removed"

type Refusal = AccessReviewRefused["reason"]

export const makeAccessReviewService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const managers = yield* MemberManagers
  const authorized = scopedCommand(authorization)

  const refuse = (tenantId: string, reason: Refusal) =>
    Effect.fail(new AccessReviewRefused({ tenantId, reason }))

  /** The reviews with how far each is, the newest first; one review when an id is given. */
  const readReviews = Effect.fnUntraced(function* (tenantId: string, reviewId?: string) {
    const count = (answer: "keep" | "remove") =>
      sql<number>`count(*) filter (where ${accessReviewAnswers.answer} = ${answer})::int`

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            review: accessReviews,
            total: sql<number>`count(${accessReviewItems.id})::int`,
            kept: count("keep"),
            removed: count("remove"),
          })
          .from(accessReviews)
          .leftJoin(accessReviewItems, eq(accessReviewItems.reviewId, accessReviews.id))
          .leftJoin(
            accessReviewAnswers,
            and(
              eq(accessReviewAnswers.itemId, accessReviewItems.id),
              sql`${accessReviewAnswers.answer} <> 'ask'`,
            ),
          )
          .where(
            and(
              eq(accessReviews.tenantId, tenantId),
              reviewId === undefined ? undefined : eq(accessReviews.id, reviewId),
            ),
          )
          .groupBy(accessReviews.id)
          .orderBy(desc(accessReviews.id)),
      "authorization.access_review.list",
    )

    return rows.map(({ review, total, kept, removed }): AccessReview => ({
      id: review.id,
      dueOn: review.dueOn,
      openedBy: review.openedBy,
      openedAt: review.createdAt.toISOString(),
      closedAt: review.closedAt?.toISOString() ?? null,
      items: { total, kept, removed, unanswered: total - kept - removed },
    }))
  })

  const requireReview = Effect.fnUntraced(function* (tenantId: string, reviewId: string) {
    const [review] = yield* readReviews(tenantId, reviewId)

    return review ?? (yield* Effect.fail(new AccessReviewNotFound({ tenantId, id: reviewId })))
  })

  const insertReview = (tenantId: string, dueOn: string, openedBy: string) =>
    database
      .query(
        (db) =>
          db
            .insert(accessReviews)
            .values({ tenantId, dueOn, openedBy })
            .returning({ id: accessReviews.id }),
        "authorization.access_review.open",
      )
      .pipe(
        Effect.map((rows) => rows[0]!.id),
        Effect.mapError((error) =>
          isDatabaseConstraint(error, "access_reviews_open_key")
            ? new AccessReviewRefused({ tenantId, reason: "already_open" })
            : error,
        ),
      )

  const open = Effect.fn("AccessReviewService.open")(function* (
    input: Schema.Codec.Encoded<typeof OpenAccessReviewInput>,
  ) {
    const { principal, tenantId, dueOn } = yield* authorized(
      OpenAccessReviewInput,
      AuthorizationCapabilities.accessReviewOpen,
    )(input)

    yield* requireNotPast(database, tenantId, dueOn).pipe(
      Effect.catchTag("GrantEndsInPast", () => refuse(tenantId, "due_in_past")),
    )

    return yield* database.withTransaction(
      Effect.gen(function* () {
        // Access does not change while it is listed.
        yield* lockAccess(database, tenantId)
        const reviewId = yield* insertReview(tenantId, dueOn, principal.userAccountId)
        const access = yield* readAccessNow(database, tenantId)
        const managerOf = yield* managers.managersIn(tenantId)
        const active = new Set(yield* authorization.listActiveMemberIds(tenantId))

        const items = access.map((found) => {
          const manager = managerOf.get(found.userAccountId)

          return {
            tenantId,
            reviewId,
            ...found,
            capabilities: [...found.capabilities],
            reviewerId: manager !== undefined && active.has(manager) ? manager : null,
          }
        })

        if (items.length > 0) {
          yield* database.query(
            (db) => db.insert(accessReviewItems).values(items),
            "authorization.access_review.collect",
          )
        }

        return yield* requireReview(tenantId, reviewId).pipe(Effect.orDie)
      }),
      "authorization.access_review.open.atomic",
    )
  })

  const close = Effect.fn("AccessReviewService.close")(function* (
    input: Schema.Codec.Encoded<typeof AccessReviewInput>,
  ) {
    const { principal, tenantId, reviewId } = yield* authorized(
      AccessReviewInput,
      AuthorizationCapabilities.accessReviewOpen,
    )(input)

    const closed = yield* database.query(
      (db) =>
        db
          .update(accessReviews)
          .set({ closedAt: sql`now()`, closedBy: principal.userAccountId })
          .where(
            and(
              eq(accessReviews.tenantId, tenantId),
              eq(accessReviews.id, reviewId),
              isNull(accessReviews.closedAt),
            ),
          )
          .returning({ id: accessReviews.id }),
      "authorization.access_review.close",
    )

    const review = yield* requireReview(tenantId, reviewId)

    return closed.length === 0 ? yield* refuse(tenantId, "closed") : review
  })

  const list = Effect.fn("AccessReviewService.list")(function* (
    input: Schema.Codec.Encoded<typeof ReviewScopeInput>,
  ) {
    const { tenantId } = yield* authorized(
      ReviewScopeInput,
      AuthorizationCapabilities.accessReviewDecide,
    )(input)

    const { reviewMonths } = yield* readAccessPolicy(database, tenantId)

    const [last] = yield* database.query(
      (db) =>
        db
          .select({
            nextOn: sql<
              string | null
            >`((max(${accessReviews.createdAt}) at time zone 'utc')::date + make_interval(months => ${reviewMonths}))::date::text`,
          })
          .from(accessReviews)
          .where(eq(accessReviews.tenantId, tenantId)),
      "authorization.access_review.next",
    )

    return { reviews: yield* readReviews(tenantId), nextOn: last?.nextOn ?? null }
  })

  const items = Effect.fn("AccessReviewService.items")(function* (
    input: Schema.Codec.Encoded<typeof AccessReviewInput>,
  ) {
    const { tenantId, reviewId } = yield* authorized(
      AccessReviewInput,
      AuthorizationCapabilities.accessReviewDecide,
    )(input)

    yield* requireReview(tenantId, reviewId)

    return yield* readReviewItems(database, tenantId, eq(accessReviewItems.reviewId, reviewId))
  })

  const isActive = (tenantId: string, userAccountId: string) =>
    database
      .query(
        (db) =>
          db
            .select({ status: tenantMemberships.status })
            .from(tenantMemberships)
            .where(
              and(
                eq(tenantMemberships.tenantId, tenantId),
                sql`${tenantMemberships.userAccountId}::text = ${userAccountId}`,
                eq(tenantMemberships.status, "active"),
              ),
            ),
        "authorization.access_review.member",
      )
      .pipe(Effect.map((rows) => rows.length > 0))

  const mine = Effect.fn("AccessReviewService.mine")(function* (
    input: Schema.Codec.Encoded<typeof ReviewScopeInput>,
  ) {
    const { principal, tenantId } = yield* Schema.decodeUnknownEffect(ReviewScopeInput)(input)
    const { userAccountId } = principal

    if (!(yield* isActive(tenantId, userAccountId))) return []

    const own = and(eq(accessReviewItems.reviewerId, userAccountId), isNull(accessReviews.closedAt))
    const found = yield* readReviewItems(database, tenantId, own)

    return found.filter(({ state }) => state === "waiting")
  })

  type Answering = Schema.Schema.Type<typeof AnswerAccessReviewInput>

  const requireAdministrator = Effect.fnUntraced(function* (
    { principal, tenantId, answer: given }: Answering,
    item: AccessReviewItem,
  ) {
    const capability = AuthorizationCapabilities.accessReviewDecide
    yield* authorization.authorize({ principal, tenantId, capability })

    if (
      item.state === "waiting" &&
      item.reviewerId !== null &&
      (yield* isActive(tenantId, item.reviewerId))
    ) {
      return yield* refuse(tenantId, "waits_for_manager")
    }

    if (given === "ask") return yield* refuse(tenantId, "nobody_to_ask")
  })

  /** Refuses who may not decide this item now; see the contract for who may. */
  const requireAnswerer = Effect.fnUntraced(function* (decoded: Answering, item: AccessReviewItem) {
    const { principal, tenantId } = decoded
    const { userAccountId } = principal

    if (item.userAccountId === userAccountId) return yield* refuse(tenantId, "own_access")

    const isManager =
      item.reviewerId === userAccountId && (yield* isActive(tenantId, userAccountId))

    if (isManager && isFinal(item)) return yield* refuse(tenantId, "already_answered")

    if (!isManager || item.state !== "waiting") yield* requireAdministrator(decoded, item)
  })

  /** Ends the access unless that leaves nobody who can give access. */
  const removeAccess = Effect.fnUntraced(function* (
    item: typeof accessReviewItems.$inferSelect,
    by: string,
  ) {
    const before = yield* hasAdministrator(database, item.tenantId)
    yield* endAccess(database, item, by)

    if (before && !(yield* hasAdministrator(database, item.tenantId))) {
      return yield* refuse(item.tenantId, "last_administrator")
    }
  })

  const answer = Effect.fn("AccessReviewService.answer")(function* (
    input: Schema.Codec.Encoded<typeof AnswerAccessReviewInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(AnswerAccessReviewInput)(input)
    const { principal, tenantId, itemId, note = null } = decoded
    const thisItem = eq(accessReviewItems.id, itemId)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        yield* lockAccess(database, tenantId)

        // The review is locked too, so that it is not closed under an answer.
        const [row] = yield* database.query(
          (db) =>
            db
              .select({ item: accessReviewItems, closedAt: accessReviews.closedAt })
              .from(accessReviewItems)
              .innerJoin(accessReviews, eq(accessReviews.id, accessReviewItems.reviewId))
              .where(and(eq(accessReviewItems.tenantId, tenantId), thisItem))
              .for("update"),
          "authorization.access_review.lock_item",
        )

        const [found] = yield* readReviewItems(database, tenantId, thisItem)

        if (row === undefined || found === undefined) {
          return yield* Effect.fail(new AccessReviewNotFound({ tenantId, id: itemId }))
        }

        yield* requireAnswerer(decoded, found)

        if (row.closedAt !== null) return yield* refuse(tenantId, "closed")

        if (isFinal(found)) return yield* refuse(tenantId, "already_answered")

        if (decoded.answer === "remove") yield* removeAccess(row.item, principal.userAccountId)

        yield* database.query(
          (db) =>
            db.insert(accessReviewAnswers).values({
              tenantId,
              itemId,
              answer: decoded.answer,
              note,
              answeredBy: principal.userAccountId,
            }),
          "authorization.access_review.answer",
        )

        return (yield* readReviewItems(database, tenantId, thisItem))[0]!
      }),
      "authorization.access_review.answer.atomic",
    )
  })

  return { open, close, list, items, mine, answer } satisfies AccessReviewService
})

export const AccessReviewsLive = Layer.effect(AccessReviewService, makeAccessReviewService)
