import "../../../tooling/load-env.ts"
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as Effect from "effect/Effect"
import postgres from "postgres"

import { isMain } from "../../../tooling/entrypoint.ts"
import { readRuntimeConfiguration, type TumaataRuntimeConfiguration } from "../config.ts"
import { serviceLayers } from "../layers.ts"
import {
  maintainEventDelivery,
  prepareEventDelivery,
  runEventDeliveryOnce,
} from "./event-delivery.ts"

/** Runs the event delivery for every tenant; one failed pass is reported and the next still runs. */
export const startEventDeliveryWorker = (
  url: string,
  configuration: TumaataRuntimeConfiguration,
  tickMs = 1_000,
  maintainMs = 60_000,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const client = postgres(url)
      yield* Effect.addFinalizer(() => Effect.promise(() => client.end()))
      const services = serviceLayers(client, configuration)

      const repeat = <E extends { readonly _tag: string }, R>(
        pass: Effect.Effect<void, E, R>,
        everyMs: number,
      ) =>
        Effect.forever(
          pass.pipe(
            Effect.catch((error) => Effect.logError("event delivery pass failed", error._tag)),
            Effect.andThen(Effect.sleep(everyMs)),
          ),
        )

      yield* prepareEventDelivery().pipe(
        Effect.andThen(
          Effect.all(
            [repeat(runEventDeliveryOnce(), tickMs), repeat(maintainEventDelivery(), maintainMs)],
            { concurrency: "unbounded", discard: true },
          ),
        ),
        Effect.provide(services),
      )
    }),
  )

/**
 * Runs the event delivery as its own process (ADR-0182). Every installation needs one: without it,
 * committed events wait. It serves all tenants, and several may run at once.
 */
if (isMain(import.meta.url)) {
  const url = process.env["DATABASE_URL"]

  if (url === undefined || url.trim() === "") {
    console.error("DATABASE_URL is required")
    process.exit(1)
  }

  Effect.gen(function* () {
    yield* startEventDeliveryWorker(url, yield* readRuntimeConfiguration())
  }).pipe(NodeRuntime.runMain)
}
