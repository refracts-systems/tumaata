import { and, asc, count, desc, eq, gt, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { isNotNullish } from "effect/Predicate"
import type * as Schema from "effect/Schema"

import {
  signInFailures,
  signInLocks,
  signInRuleChanges,
  signInSessions,
  tenantMemberships,
} from "../../../../db/schema/authorization.ts"
import { Database } from "../../../foundation/mod.ts"
import { AuthorizationCapabilities } from "./capabilities.ts"
import { AuthorizationService } from "./contract.ts"
import { SignInLockNotFound } from "./errors.ts"
import { scopedCommand } from "./scoped-command.ts"
import {
  OpenSignInLockInput,
  type SignInAttempt,
  SignInGuard,
  SignInLockService,
  type SignInSession,
  SignInLocksScopeInput,
} from "./sign-in-lock-contract.ts"
import { defaultFailedAttempts } from "./sign-in-rules-contract.ts"

/** How long each pause lasts; the last one repeats. */
const pauseMinutes = [1, 5, 15, 30, 60] as const

/** After the first pause, so many more failures bring the next one. */
const attemptsPerPause = 5

/** Longer than a sign-in can be renewed. */
const sessionDays = 90

/** Failures of an account that nobody signs in to any more. */
const failureDays = 90

type Limits = { readonly pauseAfter: number; readonly lockAfter: number }

/** Which pause so many failures in a row bring: 0 is none, and the lock comes after the last one. */
export const pausesFor = ({ pauseAfter, lockAfter }: Limits, failures: number) => {
  if (failures < pauseAfter) return 0
  const pauses = Math.floor((Math.min(failures, lockAfter) - pauseAfter) / attemptsPerPause) + 1

  return failures >= lockAfter ? pauses + 1 : pauses
}

/** When a lock opens by itself; null when somebody has to open it. */
export const lockOpensAt = ({ lockAfter }: Limits, failures: number, pauses: number, at: Date) => {
  if (failures >= lockAfter) return null
  const minutes = pauseMinutes[Math.max(pauses, 1) - 1] ?? pauseMinutes.at(-1)!

  return new Date(at.getTime() + minutes * 60_000)
}

/** A process that starts again reads the last minutes once more, and they must change nothing. */
const isPast = (at: Date, from: Date | null | undefined) =>
  isNotNullish(from) && at.getTime() <= from.getTime()

const isLocked = isNotNull(signInLocks.lockedAt)

const isMemberOf = (tenantId: string) =>
  and(
    eq(tenantMemberships.userAccountId, signInLocks.userAccountId),
    eq(tenantMemberships.tenantId, tenantId),
    eq(tenantMemberships.status, "active"),
  )

export const makeSignInLockService = Effect.gen(function* () {
  const database = yield* Database
  const authorized = scopedCommand(yield* AuthorizationService)
  const capability = AuthorizationCapabilities.signInLockOpen

  const list = Effect.fn("SignInLockService.list")(function* (
    input: Schema.Codec.Encoded<typeof SignInLocksScopeInput>,
  ) {
    const { tenantId } = yield* authorized(SignInLocksScopeInput, capability)(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            userAccountId: tenantMemberships.userAccountId,
            lockedAt: sql<Date>`${signInLocks.lockedAt}`.mapWith(signInLocks.lockedAt),
            opensAt: signInLocks.opensAt,
            openedBy: signInLocks.openedBy,
            failedAttempts: db.$count(
              signInFailures,
              eq(signInFailures.subject, signInLocks.subject),
            ),
          })
          .from(signInLocks)
          .innerJoin(tenantMemberships, isMemberOf(tenantId))
          .where(isLocked)
          .orderBy(sql`${signInLocks.opensAt} nulls first`, asc(signInLocks.lockedAt))
          .limit(200),
      "authorization.sign_in_lock.list",
    )

    return rows.map(({ lockedAt, opensAt, openedBy, ...row }) => ({
      ...row,
      lockedAt: lockedAt.toISOString(),
      opensAt: opensAt?.toISOString() ?? null,
      opening: openedBy !== null,
    }))
  })

  const open = Effect.fn("SignInLockService.open")(function* (
    input: Schema.Codec.Encoded<typeof OpenSignInLockInput>,
  ) {
    const { principal, tenantId, userAccountId } = yield* authorized(
      OpenSignInLockInput,
      capability,
    )(input)

    const asked = yield* database.query(
      (db) =>
        db
          .update(signInLocks)
          .set({ openedBy: principal.userAccountId })
          .from(tenantMemberships)
          .where(and(isMemberOf(tenantId), eq(signInLocks.userAccountId, userAccountId), isLocked))
          .returning({ subject: signInLocks.subject }),
      "authorization.sign_in_lock.open",
    )

    if (asked.length === 0) {
      return yield* Effect.fail(new SignInLockNotFound({ tenantId, userAccountId }))
    }
  })

  return { list, open } satisfies SignInLockService
})

export const SignInLocksLive = Layer.effect(SignInLockService, makeSignInLockService)

export const makeSignInGuard = Effect.gen(function* () {
  const database = yield* Database

  /** The provider has one set of rules, so the newest change of any tenant holds. */
  const readLimits = database
    .query(
      (db) =>
        db
          .select({
            pauseAfter: signInRuleChanges.maxFailedAttempts,
            lockAfter: signInRuleChanges.lockAfter,
          })
          .from(signInRuleChanges)
          .orderBy(desc(signInRuleChanges.id))
          .limit(1),
      "authorization.sign_in_guard.limits",
    )
    .pipe(
      Effect.map(([last]): Limits | null => {
        if (last === undefined) return defaultFailedAttempts
        const { pauseAfter, lockAfter } = last

        return pauseAfter === null || lockAfter === null ? null : { pauseAfter, lockAfter }
      }),
    )

  const failuresOf = (subject: string) =>
    database
      .query(
        (db) =>
          db
            .select({ failures: count() })
            .from(signInFailures)
            .where(eq(signInFailures.subject, subject)),
        "authorization.sign_in_guard.failures",
      )
      .pipe(Effect.map(([row]) => row?.failures ?? 0))

  type LockChange = Partial<typeof signInLocks.$inferInsert>

  const save = (subject: string, change: LockChange) =>
    database.query(
      (db) =>
        db
          .insert(signInLocks)
          .values({ subject, ...change })
          .onConflictDoUpdate({ target: signInLocks.subject, set: change }),
      "authorization.sign_in_guard.save",
    )

  /** The person got in, or somebody opened the account: counting starts again. */
  const startAgain = Effect.fnUntraced(function* (subject: string, at: Date) {
    yield* database.query(
      (db) =>
        db
          .delete(signInFailures)
          .where(and(eq(signInFailures.subject, subject), lte(signInFailures.occurredAt, at))),
      "authorization.sign_in_guard.forget",
    )
    yield* save(subject, {
      pauses: 0,
      lockedAt: null,
      opensAt: null,
      openedBy: null,
      failuresFrom: at,
      locksFrom: at,
    })
  })

  type KnownLock = typeof signInLocks.$inferSelect | undefined

  const noteFailure = ({ eventId, subject, occurredAt }: SignInAttempt, known: KnownLock) =>
    isPast(occurredAt, known?.failuresFrom)
      ? Effect.void
      : database.query(
          (db) =>
            db
              .insert(signInFailures)
              .values({ eventId, subject, occurredAt })
              .onConflictDoNothing(),
          "authorization.sign_in_guard.failed",
        )

  /** Most sign-ins follow no failure and leave nothing behind. */
  const noteSignIn = Effect.fnUntraced(function* (
    { subject, occurredAt }: SignInAttempt,
    known: KnownLock,
  ) {
    // A locked account does not sign in, so this is only an event that came out of order.
    if (isNotNullish(known?.lockedAt)) return

    if ((known?.pauses ?? 0) > 0 || (yield* failuresOf(subject)) > 0) {
      yield* startAgain(subject, occurredAt)
    }
  })

  const noteLock = Effect.fnUntraced(function* (
    { subject, userAccountId, by, occurredAt }: SignInAttempt,
    known: KnownLock,
    limits: Limits | null,
  ) {
    // Read again, it must not take back what somebody asked for since.
    if (isPast(occurredAt, known?.lockedAt)) return

    const failures = yield* failuresOf(subject)
    const pauses = limits === null ? 0 : pausesFor(limits, failures)
    // Whoever locks an account by hand decides when it opens.
    const opensByItself = by !== "person" && limits !== null

    yield* save(subject, {
      userAccountId: userAccountId ?? null,
      pauses,
      lockedAt: occurredAt,
      opensAt: opensByItself ? lockOpensAt(limits, failures, pauses, occurredAt) : null,
      openedBy: null,
    })
  })

  const observeOne = Effect.fnUntraced(function* (attempt: SignInAttempt, limits: Limits | null) {
    const { subject, kind, by, occurredAt } = attempt

    const [known] = yield* database.query(
      (db) => db.select().from(signInLocks).where(eq(signInLocks.subject, subject)),
      "authorization.sign_in_guard.lock",
    )

    if (kind === "failed") return yield* noteFailure(attempt, known)

    if (isPast(occurredAt, known?.locksFrom)) return

    if (kind === "signed_in") return yield* noteSignIn(attempt, known)

    if (kind === "locked") return yield* noteLock(attempt, known, limits)

    // The guard notes its own openings when it makes them.
    if (by !== "guard") yield* startAgain(subject, occurredAt)
  })

  const observe = Effect.fn("SignInGuard.observe")(function* (
    attempts: ReadonlyArray<SignInAttempt>,
    sessions: ReadonlyArray<SignInSession>,
  ) {
    if (sessions.length > 0) {
      yield* database.query(
        (db) =>
          db
            .insert(signInSessions)
            .values([...sessions])
            .onConflictDoNothing(),
        "authorization.sign_in_guard.sessions",
      )
    }

    if (attempts.length === 0) return
    const limits = yield* readLimits

    for (const attempt of attempts) {
      yield* database.withTransaction(
        observeOne(attempt, limits),
        "authorization.sign_in_guard.observe",
      )
    }

    yield* database.query(
      (db) =>
        db
          .delete(signInSessions)
          .where(lt(signInSessions.signedInAt, sql`now() - make_interval(days => ${sessionDays})`)),
      "authorization.sign_in_guard.old_sessions",
    )
    yield* database.query(
      (db) =>
        db
          .delete(signInFailures)
          .where(lt(signInFailures.occurredAt, sql`now() - make_interval(days => ${failureDays})`)),
      "authorization.sign_in_guard.old_failures",
    )
  })

  const due = Effect.fn("SignInGuard.due")(function* (at: Date) {
    const open = yield* database.query(
      (db) =>
        db
          .select({ subject: signInLocks.subject })
          .from(signInLocks)
          .where(and(isLocked, or(lte(signInLocks.opensAt, at), isNotNull(signInLocks.openedBy)))),
      "authorization.sign_in_guard.to_open",
    )

    const limits = yield* readLimits

    if (limits === null) return { lock: [], open: open.map(({ subject }) => subject) }

    // The provider makes the first pause itself; it knows nothing of the later ones.
    const failing = yield* database.query(
      (db) =>
        db
          .select({
            subject: signInFailures.subject,
            failures: count(),
            pauses: sql<number>`coalesce(max(${signInLocks.pauses}), 0)`.mapWith(Number),
          })
          .from(signInFailures)
          .leftJoin(signInLocks, eq(signInLocks.subject, signInFailures.subject))
          .where(isNull(signInLocks.lockedAt))
          .groupBy(signInFailures.subject)
          .having(gt(count(), limits.pauseAfter - 1)),
      "authorization.sign_in_guard.failing",
    )

    return {
      open: open.map(({ subject }) => subject),
      lock: failing.flatMap(({ subject, failures, pauses }) =>
        pausesFor(limits, failures) > pauses ? [subject] : [],
      ),
    }
  })

  const opened = Effect.fn("SignInGuard.opened")(function* (subject: string, at: Date) {
    const [known] = yield* database.query(
      (db) =>
        db
          .select({ openedBy: signInLocks.openedBy })
          .from(signInLocks)
          .where(eq(signInLocks.subject, subject)),
      "authorization.sign_in_guard.opened_by",
    )

    // Somebody who looked at it gives all attempts back; the end of a pause gives only the next few.
    yield* known === undefined || known.openedBy === null
      ? save(subject, { lockedAt: null, opensAt: null, locksFrom: at })
      : startAgain(subject, at)
  })

  const knowsSignIns = database
    .query(
      (db) => db.select({ id: signInSessions.id }).from(signInSessions).limit(1),
      "authorization.sign_in_guard.knows",
    )
    .pipe(Effect.map((known) => known.length > 0))

  return { observe, due, opened, knowsSignIns } satisfies SignInGuard
})

export const SignInGuardLive = Layer.effect(SignInGuard, makeSignInGuard)
