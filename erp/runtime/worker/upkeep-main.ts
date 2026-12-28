import "../../../tooling/load-env.ts"
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import postgres from "postgres"

import { UpkeepRecorderLive } from "../../../framework/modules/authorization/mod.ts"
import { PostgresDatabaseLive } from "../../../framework/platform/mod.ts"
import { isMain } from "../../../tooling/entrypoint.ts"
import type { RuntimeEnvironment } from "../config.ts"
import { checkUpkeepOnce, imageVersion, parseSecretDates, type UpkeepSettings } from "./upkeep.ts"

/** Secrets that every deployment has; they count as unrecorded until somebody says when they were made. */
const expectedSecrets = (environment: RuntimeEnvironment) => [
  "database",
  ...(environment.get("TUMAATA_EMAIL_SENDING") === "true" ? ["smtp"] : []),
]

export const readUpkeepSettings = (environment: RuntimeEnvironment): UpkeepSettings => {
  const image = environment.get("TUMAATA_ZITADEL_IMAGE")

  const recorded = [
    "TUMAATA_IDENTITY_SECRET_DATES",
    "TUMAATA_EMERGENCY_SECRET_DATES",
    "TUMAATA_SECRET_DATES",
  ].map((name) => environment.get(name) ?? "")

  return {
    zitadelVersion:
      image === undefined || environment.get("TUMAATA_ZITADEL_ADVISORIES") === "off"
        ? undefined
        : imageVersion(image),
    secretDates: new Map([
      ...expectedSecrets(environment).map((name) => [name, undefined] as const),
      ...parseSecretDates(recorded.join(" ")),
    ]),
  }
}

/**
 * Checks once a day, as its own process, whether the sign-in system or a secret needs somebody
 * (ADR-0243). It has no secret but the address of the database, because it alone asks an outside service.
 */
if (isMain(import.meta.url)) {
  const url = process.env["DATABASE_URL"]

  if (!url) {
    console.error("DATABASE_URL is required")
    process.exit(1)
  }

  const settings = readUpkeepSettings({ get: (name) => process.env[name] })
  const client = postgres(url, { max: 1 })

  // A failed check is tried again within the hour, so an answer is stale only after days of failures.
  Effect.forever(
    Effect.suspend(() => checkUpkeepOnce(settings, new Date())).pipe(
      Effect.as("24 hours" as const),
      Effect.catch((error) =>
        Effect.as(Effect.logError("upkeep check failed", error._tag), "1 hour" as const),
      ),
      Effect.flatMap(Effect.sleep),
    ),
  ).pipe(
    Effect.provide(UpkeepRecorderLive.pipe(Layer.provide(PostgresDatabaseLive(client)))),
    Effect.ensuring(Effect.promise(() => client.end())),
    NodeRuntime.runMain,
  )
}
