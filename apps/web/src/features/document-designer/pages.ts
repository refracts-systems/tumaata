import { createEffect, createSignal, onSettled } from "solid-js"

import {
  type DocumentContract,
  type FormTemplate,
  imagesOf,
  type TemplateProblem,
} from "../../../../../framework/foundation/document-template/mod.ts"
import type {
  RenderPreview,
  RenderProblem,
} from "../../../../../framework/platform/document-engine/mod.ts"
import type { EngineClient, RenderJob } from "../../shared/document-engine/client.ts"
import { createPreviewLoop, jobFor } from "./preview.ts"
import type { TemplateImage } from "./service.ts"

/** The pages the engine draws of a form, which both the simple and the advanced screen show. */

/** A reason a document would not print whole, and the part to look at. */
export interface Problem {
  readonly kind: TemplateProblem["kind"] | RenderProblem["kind"]
  readonly node: string | null
  readonly detail: string
  /** The sample that shows it, when only a document does. */
  readonly sample?: string
}

export interface ImageSource {
  readonly images: ReadonlyArray<TemplateImage>
  readonly loadImage: (name: string) => Promise<Uint8Array>
}

type Bytes = ReadonlyMap<string, Uint8Array>

/** The images the engine can draw: the bytes of every image the template places. */
export const createImages = (input: ImageSource, template: () => FormTemplate) => {
  const [list, setList] = createSignal(input.images)
  const [bytes, setBytes] = createSignal<ReadonlyMap<string, Uint8Array>>(new Map())
  const asked = new Set<string>()

  const keep = (name: string, content: Uint8Array) => {
    setBytes((known) => new Map([...known, [name, content]]))
  }

  createEffect(
    () => imagesOf(template()),
    (names) => {
      for (const name of names) {
        if (asked.has(name)) continue
        asked.add(name)
        // An image that cannot be read stays empty, and the check of the template names it.
        void input.loadImage(name).then(
          (content) => keep(name, content),
          () => asked.delete(name),
        )
      }
    },
  )

  return {
    list,
    bytes,
    add: (image: TemplateImage, content: Uint8Array) => {
      asked.add(image.name)
      keep(image.name, content)
      setList((known) => [...known.filter((one) => one.name !== image.name), image])
    },
  }
}

type Status = "loading" | "ready" | "failed"

/** The pages of the chosen sample and the problems of every sample. */
export const createPages = (
  contract: DocumentContract,
  engine: EngineClient,
  template: () => FormTemplate,
  images: () => Bytes,
  /** What to draw in place of the page that prints, such as one with field names. */
  instead: (sample: string, images: Bytes) => RenderJob | undefined,
) => {
  const samples = contract.samples.map((sample) => sample.name)
  const [sample, setSample] = createSignal(samples[0] ?? "")
  const [preview, setPreview] = createSignal<RenderPreview | null>(null)
  const [status, setStatus] = createSignal<Status>("loading")
  const [checked, setChecked] = createSignal(false)
  const [attempt, setAttempt] = createSignal(0)

  const [found, setFound] = createSignal<ReadonlyMap<string, ReadonlyArray<RenderProblem>>>(
    new Map(),
  )

  const loop = createPreviewLoop(engine, {
    onPreview: (_, next) => {
      setPreview(next)
      setStatus("ready")
    },
    onProblems: (name, problems) => {
      setStatus("ready")
      setFound((known) => new Map([...known, [name, problems]]))
    },
    onChecked: () => setChecked(true),
    onFailed: () => setStatus("failed"),
  })

  createEffect(
    () => ({
      shown: sample(),
      now: template(),
      bytes: images(),
      drawn: instead(sample(), images()),
      again: attempt(),
    }),
    ({ shown, now, bytes, drawn }) => {
      setChecked(false)

      loop.request(shown, samples, (name) => jobFor(contract, now, name, bytes), drawn)
    },
  )

  onSettled(() => loop.stop)

  return {
    sample,
    setSample,
    preview,
    status,
    checked,
    found,
    retry: () => {
      setStatus("loading")
      setAttempt((count) => count + 1)
    },
    job: () => jobFor(contract, template(), sample(), images()),
  }
}

export type Pages = ReturnType<typeof createPages>

/** Every reason to refuse a form, of the form itself and of its samples. */
export const problemsOf = (
  own: ReadonlyArray<TemplateProblem>,
  found: ReadonlyMap<string, ReadonlyArray<RenderProblem>>,
): ReadonlyArray<Problem> => {
  const all: ReadonlyArray<Problem> = [
    ...own,
    ...[...found].flatMap(([sample, list]) => list.map((one) => ({ ...one, sample }))),
  ]

  // What repeats on every page has its problem on every page, and is said once.
  return [...new Map(all.map((problem) => [JSON.stringify(problem), problem])).values()]
}
