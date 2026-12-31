import "../../../tooling/load-env.ts"
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as Effect from "effect/Effect"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as HttpApiScalar from "effect/http-api/HttpApiScalar"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import postgres, { type Sql } from "postgres"

import { EventDeliveryService } from "../../../framework/modules/messaging/mod.ts"
import { asPostgresClient, validatePostgresVersion } from "../../../framework/platform/mod.ts"
import { isMain } from "../../../tooling/entrypoint.ts"
import { EmailSending } from "../../modules/communication/mod.ts"
import { createNodeServer } from "../adapters/node-server.ts"
import { readRuntimeConfiguration, type TumaataRuntimeConfiguration } from "../config.ts"
import { serviceLayers } from "../layers.ts"
import { TumaataApi } from "./api.ts"
import { CurrentRuntimeConfiguration } from "./api.ts"
import { ApiHandlers, BearerAuthLive } from "./handlers.ts"
import { requestBodyLimitLayer } from "./request-limits.ts"
import { unreadableRequestLayer } from "./unreadable-requests.ts"

export { serviceLayers } from "../layers.ts"

/** Every route with its live services, not bound to a server. */
export const makeApiRoutes = (
  client: Sql,
  configuration: TumaataRuntimeConfiguration,
  replicaClient?: Sql,
) => {
  if (configuration.postgresReadYourWrites !== undefined && replicaClient === undefined) {
    throw new Error("PostgreSQL read-your-writes requires a replica client")
  }

  const services = serviceLayers(client, configuration, undefined, replicaClient)
  const authMiddleware = BearerAuthLive.pipe(Layer.provide(services))

  const handlers = ApiHandlers.pipe(
    Layer.provide(Layer.succeed(EmailSending)(configuration.emailSending ?? false)),
    Layer.provide(Layer.succeed(CurrentRuntimeConfiguration)(configuration)),
    Layer.provide(authMiddleware),
    Layer.provide(services),
  )

  const apiLayer = HttpApiBuilder.layer(TumaataApi).pipe(
    Layer.provide(handlers),
    Layer.provide(HttpApiScalar.layer(TumaataApi)),
  )

  return Layer.mergeAll(apiLayer, requestBodyLimitLayer, unreadableRequestLayer).pipe(
    Layer.provide(services),
  )
}

export const makeApiLayer = (
  client: Sql,
  configuration: TumaataRuntimeConfiguration,
  port = 8000,
  replicaClient?: Sql,
) =>
  makeApiRoutes(client, configuration, replicaClient).pipe(
    HttpRouter.serve,
    Layer.provide(NodeHttpServer.layer(createNodeServer, { port })),
  )

export const startApi = (url: string, port = 8000) =>
  Effect.scoped(
    Effect.gen(function* () {
      const configuration = yield* readRuntimeConfiguration()
      const client = postgres(url)
      yield* Effect.addFinalizer(() => Effect.promise(() => client.end()))
      yield* validatePostgresVersion(asPostgresClient(client))

      // Events appended to a restored PgQue would be skipped, so refuse before the first request.
      yield* Effect.flatMap(EventDeliveryService, (delivery) => delivery.verify()).pipe(
        Effect.provide(serviceLayers(client, configuration)),
      )

      const replicaClient =
        configuration.postgresReadYourWrites === undefined
          ? undefined
          : postgres(configuration.postgresReadYourWrites.replicaUrl)

      if (replicaClient !== undefined) {
        yield* Effect.addFinalizer(() => Effect.promise(() => replicaClient.end()))
        yield* validatePostgresVersion(asPostgresClient(replicaClient))
      }

      yield* Layer.launch(makeApiLayer(client, configuration, port, replicaClient))
    }),
  )

if (isMain(import.meta.url)) {
  const url = process.env["DATABASE_URL"]

  if (url === undefined || url.trim() === "") {
    console.error("DATABASE_URL is required")
    process.exit(1)
  }

  const port = Number.parseInt(process.env["PORT"] ?? "8000", 10)
  startApi(url, port).pipe(NodeRuntime.runMain)
}
