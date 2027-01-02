import { sql } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { applicationRates } from "../../../../db/schema/authorization.ts"
import { Database, type DatabaseFailure } from "../../../foundation/mod.ts"
import { ApplicationTooFast } from "./errors.ts"

/** Each request uses up this much time, so an application makes 600 a minute for as long as it likes. */
const MillisecondsPerRequest = 100

/** How many it may send at once after it was quiet. */
const Burst = 100

const ahead = sql`make_interval(secs => ${(Burst * MillisecondsPerRequest) / 1_000})`
const one = sql`make_interval(secs => ${MillisecondsPerRequest / 1_000})`

type Asking = { readonly tenantId: string; readonly applicationId: string }

export interface ApplicationRates {
  /** Counts one request, or refuses it and says when the next one is let in. */
  readonly take: (input: Asking) => Effect.Effect<void, ApplicationTooFast | DatabaseFailure>
}

/** How many requests one application may send (ADR-0316). */
export const ApplicationRates = Context.Service<ApplicationRates>("tumaata/ApplicationRates")

export const makeApplicationRates = Effect.gen(function* () {
  const database = yield* Database

  const take = Effect.fn("ApplicationRates.take")(function* ({ tenantId, applicationId }: Asking) {
    const [taken] = yield* database.query(
      (db) =>
        db
          .insert(applicationRates)
          .values({ tenantId, applicationId, usedUntil: sql`now() + ${one}` })
          .onConflictDoUpdate({
            target: [applicationRates.tenantId, applicationRates.applicationId],
            set: { usedUntil: sql`greatest(${applicationRates.usedUntil}, now()) + ${one}` },
            // A refused request uses up nothing, so waiting always helps.
            setWhere: sql`${applicationRates.usedUntil} + ${one} <= now() + ${ahead}`,
          })
          .returning({ applicationId: applicationRates.applicationId }),
      "authorization.application.rate",
    )

    if (taken === undefined)
      return yield* Effect.fail(new ApplicationTooFast({ retryAfterSeconds: 1 }))
  })

  return { take } satisfies ApplicationRates
})

export const ApplicationRatesLive = Layer.effect(ApplicationRates, makeApplicationRates)

/** For tests of something else: every application may send what it likes. */
export const ApplicationRatesUnlimited = Layer.succeed(ApplicationRates, {
  take: () => Effect.void,
})
