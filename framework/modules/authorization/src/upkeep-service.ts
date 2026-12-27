import { and, asc, notInArray, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as Schema from "effect/Schema"

import { upkeepChecks } from "../../../../db/schema/authorization.ts"
import { Database } from "../../../foundation/mod.ts"
import { AuthorizationCapabilities } from "./capabilities.ts"
import { AuthorizationService } from "./contract.ts"
import { hasOtherTenants } from "./other-tenants.ts"
import { scopedCommand } from "./scoped-command.ts"
import {
  type Upkeep,
  type UpkeepFinding,
  UpkeepRecorder,
  UpkeepScopeInput,
  UpkeepService,
  upkeepStaleDays,
} from "./upkeep-contract.ts"

const staleMs = upkeepStaleDays * 86_400_000

export const makeUpkeepService = Effect.gen(function* () {
  const database = yield* Database
  const authorized = scopedCommand(yield* AuthorizationService)

  const read = Effect.fn("UpkeepService.read")(function* (
    input: Schema.Codec.Encoded<typeof UpkeepScopeInput>,
    at = new Date(),
  ) {
    const { tenantId } = yield* authorized(
      UpkeepScopeInput,
      AuthorizationCapabilities.upkeepRead,
    )(input)

    if (yield* hasOtherTenants(database, tenantId)) {
      return { sharedWithOtherTenants: true, checks: [] } satisfies Upkeep
    }

    const rows = yield* database.query(
      (db) => db.select().from(upkeepChecks).orderBy(asc(upkeepChecks.subject)),
      "authorization.upkeep.read",
    )

    return {
      sharedWithOtherTenants: false,
      checks: rows.map(({ checkedAt, ...check }) => ({
        ...check,
        checkedAt: checkedAt.toISOString(),
        stale: at.getTime() - checkedAt.getTime() > staleMs,
      })),
    } satisfies Upkeep
  })

  return { read } satisfies UpkeepService
})

export const UpkeepLive = Layer.effect(UpkeepService, makeUpkeepService)

export const makeUpkeepRecorder = Effect.gen(function* () {
  const database = yield* Database

  const replace = Effect.fn("UpkeepRecorder.replace")(function* (
    prefix: string,
    findings: ReadonlyArray<UpkeepFinding>,
  ) {
    const subjects = findings.map(({ subject }) => subject)

    yield* database.withTransaction(
      Effect.gen(function* () {
        yield* database.query(
          (db) =>
            db
              .delete(upkeepChecks)
              .where(
                and(
                  sql`starts_with(${upkeepChecks.subject}, ${prefix})`,
                  subjects.length === 0 ? undefined : notInArray(upkeepChecks.subject, subjects),
                ),
              ),
          "authorization.upkeep.remove",
        )

        if (findings.length === 0) return

        // A finding keeps its ID, so that its situation goes on.
        yield* database.query(
          (db) =>
            db
              .insert(upkeepChecks)
              .values([...findings])
              .onConflictDoUpdate({
                target: upkeepChecks.subject,
                set: {
                  state: sql`excluded.state`,
                  current: sql`excluded.current`,
                  wanted: sql`excluded.wanted`,
                  reference: sql`excluded.reference`,
                  checkedAt: sql`now()`,
                },
              }),
          "authorization.upkeep.record",
        )
      }),
    )
  })

  const recordFirst = (finding: UpkeepFinding) =>
    database
      .query(
        (db) => db.insert(upkeepChecks).values(finding).onConflictDoNothing(),
        "authorization.upkeep.record_first",
      )
      .pipe(Effect.asVoid)

  return { replace, recordFirst } satisfies UpkeepRecorder
})

export const UpkeepRecorderLive = Layer.effect(UpkeepRecorder, makeUpkeepRecorder)
