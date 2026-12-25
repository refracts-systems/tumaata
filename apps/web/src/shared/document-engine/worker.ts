import type { FontFamily } from "../../../../../framework/foundation/document-template/mod.ts"
import {
  type DocumentEngine,
  RenderRefused,
  startDocumentEngine,
} from "../../../../../framework/platform/document-engine/mod.ts"
import engineUrl from "../../../../../framework/platform/document-engine/engine.wasm.gz?url"
import { fontUrls } from "./fonts.ts"
import type { RenderJob, WorkerAnswer, WorkerRequest } from "./protocol.ts"

/** Lays out documents beside the page, so a long document never stops typing or dragging. */

const bytesOf = async (url: string) => {
  const response = await fetch(url)

  if (!response.ok) throw new Error(`${response.status} ${new URL(url, location.href).pathname}`)

  return new Uint8Array(await response.arrayBuffer())
}

let started: Promise<DocumentEngine> | undefined
const families = new Map<FontFamily, Promise<void>>()
const images = new Set<string>()

const once = <Value>(run: Promise<Value>, forget: () => void) => {
  run.catch(forget)

  return run
}

const engine = () => {
  started ??= once(bytesOf(engineUrl).then(startDocumentEngine), () => {
    started = undefined
  })

  return started
}

const addFamily = async (family: FontFamily) => {
  const [files, host] = await Promise.all([Promise.all(fontUrls[family].map(bytesOf)), engine()])

  for (const file of files) host.addFont(file)
}

const familyReady = (family: FontFamily) => {
  const known = families.get(family)

  if (known !== undefined) return known
  const loading = once(addFamily(family), () => families.delete(family))
  families.set(family, loading)

  return loading
}

const readyFor = async (job: RenderJob) => {
  const [host] = await Promise.all([engine(), ...job.fonts.map(familyReady)])

  for (const [name, image] of job.images) {
    if (!images.has(name)) host.addImage(name, image)
    images.add(name)
  }

  return host
}

const draw = async ({ id, output, job }: WorkerRequest): Promise<WorkerAnswer> => {
  const host = await readyFor(job)

  return output === "preview"
    ? { id, kind: "preview", preview: host.preview(job.request) }
    : { id, kind: "pdf", pdf: host.pdf(job.request) }
}

const answer = (request: WorkerRequest) =>
  draw(request).catch((error): WorkerAnswer => {
    const { id } = request

    if (error instanceof RenderRefused) return { id, kind: "refused", problems: error.problems }

    return { id, kind: "failed", reason: error instanceof Error ? error.message : "" }
  })

globalThis.addEventListener("message", (event: MessageEvent<WorkerRequest>) => {
  void answer(event.data).then((result) => globalThis.postMessage(result))
})
