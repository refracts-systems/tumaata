import type {
  RenderPreview,
  RenderProblem,
} from "../../../../../framework/platform/document-engine/mod.ts"
import type { RenderJob, WorkerAnswer, WorkerRequest } from "./protocol.ts"

export type { RenderJob } from "./protocol.ts"

/** The engine could not be loaded, or it stopped. Trying again starts a new one. */
export class EngineUnavailable extends Error {
  constructor(reason: string) {
    super(reason)
    this.name = "EngineUnavailable"
  }
}

/** The engine read the document and will not print it, for these reasons. */
export class PrintRefused extends Error {
  readonly problems: ReadonlyArray<RenderProblem>

  constructor(problems: ReadonlyArray<RenderProblem>) {
    super(problems.map((found) => found.detail).join("; "))
    this.name = "PrintRefused"
    this.problems = problems
  }
}

export interface EngineClient {
  readonly preview: (job: RenderJob) => Promise<RenderPreview>
  readonly pdf: (job: RenderJob) => Promise<Uint8Array<ArrayBuffer>>
  readonly close: () => void
}

interface Waiting {
  readonly settle: (answer: WorkerAnswer) => void
  readonly fail: (error: EngineUnavailable) => void
}

const failure = (answer: WorkerAnswer) =>
  answer.kind === "refused"
    ? new PrintRefused(answer.problems)
    : new EngineUnavailable(answer.kind === "failed" ? answer.reason : answer.kind)

/** The document engine in its own thread. It is fetched when the first document asks for it. */
export const openEngine = (): EngineClient => {
  let worker: Worker | undefined
  let next = 0
  const waiting = new Map<number, Waiting>()

  const stop = (reason: string) => {
    worker?.terminate()
    worker = undefined

    for (const { fail } of waiting.values()) fail(new EngineUnavailable(reason))
    waiting.clear()
  }

  const start = () => {
    const started = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" })
    started.addEventListener("message", ({ data }: MessageEvent<WorkerAnswer>) => {
      waiting.get(data.id)?.settle(data)
      waiting.delete(data.id)
    })
    started.addEventListener("error", (event) => stop(event.message))

    return started
  }

  const ask = (output: WorkerRequest["output"], job: RenderJob) =>
    new Promise<WorkerAnswer>((settle, fail) => {
      worker ??= start()
      const id = next++
      waiting.set(id, { settle, fail })
      worker.postMessage({ id, output, job } satisfies WorkerRequest)
    })

  return {
    preview: async (job) => {
      const answer = await ask("preview", job)

      if (answer.kind === "preview") return answer.preview
      throw failure(answer)
    },
    pdf: async (job) => {
      const answer = await ask("pdf", job)

      if (answer.kind === "pdf") return answer.pdf
      throw failure(answer)
    },
    close: () => stop("closed"),
  }
}
