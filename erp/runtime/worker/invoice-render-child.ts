import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { DocumentRendererFailure } from "../../../framework/foundation/mod.ts"
// This is the isolated process composition root for the concrete renderer.
// eslint-disable-next-line anti-slop-effect/no-service-constructor-imports
import { makeTypstDocumentRenderer } from "../../../framework/platform/mod.ts"
import { IsolatedInvoiceRenderInput } from "./invoice-render-child-protocol.ts"

process.once("message", (input: Schema.Codec.Encoded<typeof IsolatedInvoiceRenderInput>) => {
  const render = Schema.decodeUnknownEffect(IsolatedInvoiceRenderInput)(input).pipe(
    Effect.flatMap((decoded) => makeTypstDocumentRenderer().render(decoded)),
    Effect.result,
  )

  void Effect.runPromise(render).then((result) => {
    const failure = Result.isFailure(result) ? result.failure : undefined

    const safeFailure =
      failure?._tag === "SchemaError"
        ? new DocumentRendererFailure({
            rendererFamily: "native-transactional",
            operation: "isolated-input",
            reason: "renderer input failed validation",
            cause: null,
          })
        : failure

    const response = Result.isSuccess(result)
      ? { status: "ok", metadata: result.success.metadata, bytes: result.success.bytes }
      : { status: "error", failure: { ...safeFailure, _tag: safeFailure?._tag, cause: null } }

    if (process.send === undefined) return
    process.send(response, () => process.disconnect())
  })
})
