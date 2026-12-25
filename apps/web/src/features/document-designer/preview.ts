import {
  type DocumentContract,
  familiesOf,
  type FormTemplate,
  imagesOf,
  resolveTemplate,
} from "../../../../../framework/foundation/document-template/mod.ts"
import type {
  RenderPreview,
  RenderProblem,
} from "../../../../../framework/platform/document-engine/mod.ts"
import {
  type EngineClient,
  PrintRefused,
  type RenderJob,
} from "../../shared/document-engine/client.ts"
import { mapNodes, put } from "./model.ts"

/** An image is drawn once its bytes are here; until then its place stays empty. */
export const jobFor = (
  contract: DocumentContract,
  template: FormTemplate,
  sample: string,
  images: ReadonlyMap<string, Uint8Array>,
  names = false,
): RenderJob => {
  const known = mapNodes(template, (node) =>
    node.kind === "image" && node.image !== undefined && !images.has(node.image)
      ? put(node, "image", undefined)
      : node,
  )

  const data = contract.samples.find((one) => one.name === sample)?.data ?? {}

  return {
    request: {
      document: resolveTemplate(contract, known, data, { names }),
      identity: `${contract.type}/${sample}`,
      // A preview belongs to no issued document, so its time is always the same.
      issuedAt: "2026-01-01T00:00:00.000Z",
    },
    fonts: [...familiesOf(known)],
    images: new Map([...images].filter(([name]) => imagesOf(known).has(name))),
  }
}

export interface PreviewEvents {
  readonly onPreview: (sample: string, preview: RenderPreview) => void
  /** The problems of a sample that is not on screen, or that the engine refused. */
  readonly onProblems: (sample: string, problems: ReadonlyArray<RenderProblem>) => void
  readonly onChecked: () => void
  readonly onFailed: () => void
}

/** Field names in place of values say nothing about what would print, so they are only shown. */
type Use = "show" | "check" | "both"

const pause = (time: number) => new Promise((resolve) => setTimeout(resolve, time))

/**
 * Draws the sample on screen after each change, then checks the others when the person stops. A
 * newer request ends an older one.
 */
export const createPreviewLoop = (engine: EngineClient, events: PreviewEvents) => {
  let current = 0

  const report = (sample: string, use: Use, problems: RenderPreview["problems"]) => {
    if (use !== "show") events.onProblems(sample, problems)
  }

  const draw = async (sample: string, job: RenderJob, use: Use) => {
    try {
      const preview = await engine.preview(job)

      if (use !== "check") events.onPreview(sample, preview)
      report(sample, use, preview.problems)
    } catch (error) {
      if (!(error instanceof PrintRefused)) throw error
      report(sample, use, error.problems)
    }
  }

  const run = async (
    turn: number,
    shown: string,
    samples: ReadonlyArray<string>,
    job: (sample: string) => RenderJob,
    named: RenderJob | undefined,
  ) => {
    /** Waits, then does the work unless a newer request came in the meantime. */
    const after = async (time: number, work: () => Promise<void> | void) => {
      await pause(time)

      if (turn === current) await work()
    }

    await after(60, () => draw(shown, named ?? job(shown), named === undefined ? "both" : "show"))
    let time = 400

    for (const sample of samples.filter((one) => named !== undefined || one !== shown)) {
      await after(time, () => draw(sample, job(sample), "check"))
      time = 0
    }

    await after(0, events.onChecked)
  }

  return {
    request: (
      shown: string,
      samples: ReadonlyArray<string>,
      job: (sample: string) => RenderJob,
      named?: RenderJob,
    ) => {
      current += 1
      run(current, shown, samples, job, named).catch(events.onFailed)
    },
    stop: () => {
      current += 1
    },
  }
}
