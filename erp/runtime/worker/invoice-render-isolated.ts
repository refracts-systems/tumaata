import { fork } from "node:child_process"
import { fileURLToPath } from "node:url"

import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  canonicalizeJson,
  type DocumentArtifact,
  type DocumentRenderRequest,
  type DocumentRenderer,
  DocumentRendererFailure,
  sha256Hex,
} from "../../../framework/foundation/mod.ts"
import {
  IsolatedInvoiceRenderInput,
  IsolatedInvoiceRenderResponse,
} from "./invoice-render-child-protocol.ts"

const failure = (operation: string, reason: string) =>
  new DocumentRendererFailure({
    rendererFamily: "native-transactional",
    operation,
    reason,
    cause: null,
  })

const matchesSource = (metadata: DocumentArtifact, request: DocumentRenderRequest) =>
  metadata.tenantId === request.tenantId &&
  metadata.snapshotId === request.snapshotId &&
  metadata.astId === request.astId &&
  metadata.fingerprintVersion === request.fingerprintVersion

const matchesRenderSettings = (metadata: DocumentArtifact, request: DocumentRenderRequest) =>
  metadata.templateId === request.templateId &&
  metadata.templateVersion === request.templateVersion &&
  metadata.documentSchemaVersion === request.documentSchemaVersion &&
  metadata.renderFingerprint === request.renderFingerprint &&
  metadata.rendererFamily === request.rendererFamily &&
  metadata.rendererVersion === request.rendererVersion &&
  canonicalizeJson(metadata.assetVersions) === canonicalizeJson(request.assetVersions)

const hasPdfSignature = (bytes: Uint8Array) =>
  bytes.byteLength >= 5 &&
  bytes[0] === 0x25 &&
  bytes[1] === 0x50 &&
  bytes[2] === 0x44 &&
  bytes[3] === 0x46 &&
  bytes[4] === 0x2d

const validPdfOutput = (metadata: DocumentArtifact, bytes: Uint8Array) =>
  metadata.mediaType === "application/pdf" &&
  metadata.status === "ready" &&
  metadata.pageCount >= 1 &&
  metadata.byteLength === bytes.byteLength &&
  bytes.byteLength <= 50_000_000 &&
  hasPdfSignature(bytes)

export const superviseInvoiceRenderChild = (
  input: Schema.Schema.Type<typeof IsolatedInvoiceRenderInput>,
  timeoutMs: number,
  spawn: () => ReturnType<typeof fork>,
) =>
  Effect.callback<unknown, DocumentRendererFailure>((resume) => {
    const closed = Promise.withResolvers<void>()
    let response: unknown
    let received = false
    let timedOut = false
    let failed = false

    let child: ReturnType<typeof fork>

    try {
      child = spawn()
    } catch {
      resume(Effect.fail(failure("isolated-process", "renderer process could not start")))

      return
    }

    const timer = setTimeout(() => {
      timedOut = true
      child.kill("SIGKILL")
    }, timeoutMs)

    child.on("message", (message: Schema.Codec.Encoded<typeof IsolatedInvoiceRenderResponse>) => {
      if (received) {
        failed = true
        child.kill("SIGKILL")

        return
      }

      received = true
      response = message
    })
    child.on("error", () => {
      failed = true
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      closed.resolve()

      if (timedOut) resume(Effect.fail(failure("isolated-timeout", "renderer timed out")))
      else if (failed || code !== 0 || !received)
        resume(Effect.fail(failure("isolated-process", "renderer process failed")))
      else resume(Effect.succeed(response))
    })

    child.send(input, (error) => {
      if (error !== null) {
        failed = true
        child.kill("SIGKILL")
      }
    })

    return Effect.promise(async () => {
      clearTimeout(timer)
      child.kill("SIGKILL")
      await closed.promise
    })
  })

/** The production bundle has the child next to it as JavaScript, which needs no loader. */
const childPath = fileURLToPath(
  import.meta.url.endsWith(".ts")
    ? new URL("./invoice-render-child.ts", import.meta.url)
    : new URL("./invoice-render-child.js", import.meta.url),
)

/** One process for one invoice, without the environment of the worker. */
export const spawnInvoiceRenderChild = (path = childPath) =>
  fork(path, [], {
    // V8 counts the memory of the engine too: at 256 it collects without end, and 1,000 lines take
    // three times as long. What bounds the process is its memory cgroup.
    execArgv: ["--max-old-space-size=384", ...(path.endsWith(".ts") ? ["--import", "tsx"] : [])],
    env: {
      PATH: process.env["PATH"] ?? "",
      SystemRoot: process.env["SystemRoot"] ?? "",
      TEMP: process.env["TEMP"] ?? "",
      TMP: process.env["TMP"] ?? "",
    },
    serialization: "advanced",
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    windowsHide: true,
  })

const runChild = (
  input: Schema.Schema.Type<typeof IsolatedInvoiceRenderInput>,
  timeoutMs: number,
  spawn = spawnInvoiceRenderChild,
) => superviseInvoiceRenderChild(input, timeoutMs, spawn)

/** Disposable-database evaluation only. Process isolation is not an operating-system sandbox. */
export const makeIsolatedInvoiceEvaluationRenderer = (
  timeoutMs = 30_000,
  spawn?: () => ReturnType<typeof fork>,
): DocumentRenderer => ({
  family: "native-transactional",
  render: Effect.fn("InvoiceEvaluation.isolatedRender")(function* (input) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000)
      return yield* Effect.fail(
        failure("isolated-config", "renderer timeout is outside the allowed range"),
      )

    const checked = yield* Schema.decodeUnknownEffect(IsolatedInvoiceRenderInput)(input)

    const raw = yield* runChild(checked, timeoutMs, spawn)

    const response = yield* Schema.decodeUnknownEffect(IsolatedInvoiceRenderResponse)(raw).pipe(
      Effect.mapError(() => failure("isolated-protocol", "renderer response failed validation")),
    )

    if (response.status === "error") return yield* Effect.fail(response.failure)

    const { metadata, bytes } = response
    const request = checked.request

    if (
      !matchesSource(metadata, request) ||
      !matchesRenderSettings(metadata, request) ||
      !validPdfOutput(metadata, bytes) ||
      (yield* sha256Hex(bytes).pipe(
        Effect.mapError(() => failure("isolated-hash", "could not verify output")),
      )) !== metadata.contentHash
    )
      return yield* Effect.fail(
        failure("isolated-output", "renderer output did not match its request"),
      )

    return { metadata, bytes }
  }),
})
