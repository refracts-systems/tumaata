import {
  serviceMillis,
  serviceUntil,
  type ServiceHours,
} from "../../../erp/modules/situations/mod.ts"
import type { TicketClock } from "./contract.ts"

const minute = 60_000

/** The shares of a target that somebody hears about (ADR-0198 decision 7). */
const thresholds = [50, 75, 100] as const

type Cause = TicketClock["segments"][number]["cause"]

export type Segment = {
  readonly mode: "running" | "paused"
  readonly cause: Cause
  readonly actor: string
  readonly note: string | null
  readonly messageId: string | null
  readonly reviewAt: Date | null
  readonly startedAt: Date
  readonly endedAt: Date | null
}

/** A clock that knows no ticket: what was promised, by which hours, and what happened since. */
export type Clock = {
  readonly targetMinutes: number | null
  readonly targetSince: Date
  readonly hours: ServiceHours
  readonly finishedAt: Date | null
  readonly breachedAt: Date | null
  readonly segments: ReadonlyArray<Segment>
}

/** What a new segment says; it starts when the one before it ends. */
export type Turn = Pick<Segment, "mode" | "cause" | "actor"> &
  Partial<Pick<Segment, "note" | "messageId" | "reviewAt">>

const begin = (turn: Turn, startedAt: Date): Segment => ({
  note: null,
  messageId: null,
  reviewAt: null,
  ...turn,
  startedAt,
  endedAt: null,
})

/** A pause ends by itself at its time to look again, so no job has to be on time for it. */
const reviewed = (segments: ReadonlyArray<Segment>, at?: Date): ReadonlyArray<Segment> => {
  const last = segments.at(-1)

  if (last === undefined || last.endedAt !== null || last.reviewAt === null) return segments

  if (at !== undefined && last.reviewAt > at) return segments

  return [
    ...segments.slice(0, -1),
    { ...last, endedAt: last.reviewAt },
    begin({ mode: "running", cause: "review_due", actor: last.actor }, last.reviewAt),
  ]
}

const closed = (segments: ReadonlyArray<Segment>, at: Date): ReadonlyArray<Segment> =>
  segments.map((segment) => (segment.endedAt === null ? { ...segment, endedAt: at } : segment))

/** Ends what goes on at `at` and starts something else. */
const turned = (segments: ReadonlyArray<Segment>, turn: Turn, at: Date) => [
  ...closed(reviewed(segments, at), at),
  begin(turn, at),
]

export const started = (actor: string, at: Date): ReadonlyArray<Segment> => [
  begin({ mode: "running", cause: "started", actor }, at),
]

/** The requester was asked: the clock stands still until they answer or the time to look again. */
export const paused = <C extends Clock>(
  clock: C,
  asked: { readonly actor: string } & {
    readonly [Key in "note" | "messageId"]: string
  } & { readonly reviewAt: Date },
  at: Date,
): C => ({
  ...clock,
  segments: turned(clock.segments, { mode: "paused", cause: "asked", ...asked }, at),
})

/** The clock goes on; one that runs already, or that its review time started, is left alone. */
export const resumed = <C extends Clock>(clock: C, turn: Omit<Turn, "mode">, at: Date): C => {
  const segments = reviewed(clock.segments, at)

  return {
    ...clock,
    segments:
      segments.at(-1)?.mode === "running"
        ? segments
        : turned(segments, { ...turn, mode: "running" }, at),
  }
}

export const finished = <C extends Clock>(clock: C, at: Date): C => ({
  ...clock,
  finishedAt: at,
  segments: closed(reviewed(clock.segments, at), at),
})

const usedIn = (hours: ServiceHours, { mode, startedAt, endedAt }: Segment, until: number) => {
  const to = Math.min(endedAt?.getTime() ?? until, until)

  return mode === "paused" || to <= startedAt.getTime()
    ? 0
    : serviceMillis(hours, startedAt.getTime(), to)
}

/** When so much service time was used, or will be if nothing changes. */
const reaches = ({ hours, segments }: Clock, millis: number) => {
  let left = millis

  for (const segment of reviewed(segments)) {
    if (segment.mode === "paused") continue
    const from = segment.startedAt.getTime()
    const worked = segment.endedAt === null ? undefined : usedIn(hours, segment, Infinity)

    if (worked === undefined || worked >= left) return serviceUntil(hours, from, left)
    left -= worked
  }

  // A clock that finished in time says when the target would have been used up.
  return serviceUntil(hours, segments.at(-1)!.endedAt!.getTime(), left)
}

/** When the target is used up. A target given later is not breached before it was given. */
export const dueOf = (clock: Clock): Date | undefined => {
  if (clock.targetMinutes === null) return undefined
  const at = reaches(clock, clock.targetMinutes * minute)

  return at === undefined ? undefined : new Date(Math.max(at, clock.targetSince.getTime()))
}

const breachOf = (clock: Clock, now: Date): Date | null => {
  if (clock.breachedAt !== null) return clock.breachedAt
  const due = dueOf(clock)

  return due !== undefined && due < (clock.finishedAt ?? now) ? due : null
}

/** Another promise from now on. The time used still counts, and a breach that happened stays. */
export const retargeted = <C extends Clock>(
  clock: C,
  targetMinutes: number | null,
  actor: string,
  at: Date,
): C => {
  const segments = reviewed(clock.segments, at)
  const { mode, note, messageId, reviewAt } = segments.at(-1)!

  return {
    ...clock,
    targetMinutes,
    targetSince: at,
    breachedAt: breachOf(clock, at),
    segments: turned(
      segments,
      { mode, cause: "reprioritized", actor, note, messageId, reviewAt },
      at,
    ),
  }
}

type Measured = Omit<TicketClock, "metric" | "cycle" | "targetSource" | "agreementId">

/** What a clock shows at an instant. */
export const measure = (clock: Clock, now: Date): Measured => {
  const { targetMinutes, hours, finishedAt } = clock
  const until = (finishedAt ?? now).getTime()
  const segments = reviewed(clock.segments, now)
  const used = segments.map((segment) => usedIn(hours, segment, until))
  const total = used.reduce((sum, part) => sum + part, 0)

  return {
    state: finishedAt === null ? (segments.at(-1)?.mode ?? "running") : "finished",
    targetMinutes,
    usedMinutes: Math.floor(total / minute),
    usedPercent:
      targetMinutes === null ? null : Math.floor((total * 100) / (targetMinutes * minute)),
    dueAt: dueOf(clock)?.toISOString() ?? null,
    finishedAt: finishedAt?.toISOString() ?? null,
    breachedAt: breachOf(clock, now)?.toISOString() ?? null,
    thresholds: thresholds.flatMap((percent) => {
      const at =
        targetMinutes === null
          ? undefined
          : reaches(clock, (targetMinutes * minute * percent) / 100)

      return at === undefined
        ? []
        : [{ percent, at: new Date(at).toISOString(), reached: at <= until }]
    }),
    timeZone: hours.timeZone,
    segments: segments.map((segment, index) => ({
      mode: segment.mode,
      cause: segment.cause,
      actor: segment.actor,
      note: segment.note,
      messageId: segment.messageId,
      reviewAt: segment.reviewAt?.toISOString() ?? null,
      startedAt: segment.startedAt.toISOString(),
      endedAt: segment.endedAt?.toISOString() ?? null,
      usedMinutes: Math.floor(used[index]! / minute),
    })),
  }
}
