import { fileURLToPath } from "node:url"

import * as NodeServices from "@effect/platform-node/NodeServices"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as ChildProcess from "effect/process/ChildProcess"
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner"
import * as Schema from "effect/Schema"
import * as Semaphore from "effect/Semaphore"
import * as Stream from "effect/Stream"

import {
  CalendarDate,
  SpreadsheetReader,
  SpreadsheetRejected,
} from "../../../framework/foundation/mod.ts"

const Cell = Schema.NullOr(Schema.Union([Schema.String, Schema.Struct({ date: CalendarDate })]))

const Answer = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      status: Schema.Literal("ok"),
      rows: Schema.Array(Schema.Array(Cell)),
    }),
    Schema.Struct({ status: Schema.Literals(["unreadable", "too_large"]) }),
  ]),
)

/** The production bundle has the child next to it as JavaScript. */
const childPath = fileURLToPath(
  import.meta.url.endsWith(".ts")
    ? new URL("./xlsx-child.ts", import.meta.url)
    : new URL("./xlsx-child.js", import.meta.url),
)

const command = (xlsx: Uint8Array, maxRows: number) =>
  ChildProcess.make(process.execPath, ["--max-old-space-size=256", childPath, String(maxRows)], {
    // The child needs no configuration, so it gets none of the server's credentials.
    env: { SystemRoot: process.env["SystemRoot"] },
    extendEnv: false,
    killSignal: "SIGKILL",
    stderr: "ignore",
    stdin: { stream: Stream.succeed(xlsx) },
    windowsHide: true,
  })

/**
 * Opens each XLSX file in its own process (ADR-0183). A small file can name a row or column so far
 * away that reading it exhausts memory; that ends the child and not the server. At most two run at
 * once, and an interrupted request ends its own.
 */
export const XlsxReaderLive = Layer.effect(
  SpreadsheetReader,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner
    const slots = yield* Semaphore.make(2)

    const readFirstSheet = Effect.fn("XlsxReader.readFirstSheet")(
      function* (xlsx: Uint8Array, maxRows: number) {
        const child = yield* spawner.spawn(command(xlsx, maxRows))
        const output = yield* Stream.mkString(Stream.decodeText(child.stdout))

        // Out of memory ends the child with an exit code or, on Linux, with a signal.
        const exitCode = yield* child.exitCode.pipe(Effect.orElseSucceed(() => 1))

        if (exitCode !== 0) {
          return yield* Effect.fail(new SpreadsheetRejected({ reason: "too_large" }))
        }

        const answer = yield* Schema.decodeEffect(Answer)(output)

        return answer.status === "ok"
          ? answer.rows
          : yield* Effect.fail(new SpreadsheetRejected({ reason: answer.status }))
      },
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: "15 seconds",
        orElse: () => Effect.fail(new SpreadsheetRejected({ reason: "too_large" })),
      }),
      // A process that cannot start, or answers something else, is a fault of the server.
      Effect.catchTags({ PlatformError: Effect.die, SchemaError: Effect.die }),
      slots.withPermits(1),
    )

    return { readFirstSheet }
  }),
).pipe(Layer.provide(NodeServices.layer))
