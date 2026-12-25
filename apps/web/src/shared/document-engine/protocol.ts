import type { FontFamily } from "../../../../../framework/foundation/document-template/mod.ts"
import type {
  RenderPreview,
  RenderProblem,
  RenderRequest,
} from "../../../../../framework/platform/document-engine/mod.ts"

/** One document to lay out, with everything the engine needs for it. */
export interface RenderJob {
  readonly request: RenderRequest
  readonly fonts: ReadonlyArray<FontFamily>
  /** Images the engine may not have yet, by the name the document gives them. */
  readonly images: ReadonlyMap<string, Uint8Array>
}

export interface WorkerRequest {
  readonly id: number
  readonly output: "preview" | "pdf"
  readonly job: RenderJob
}

export type WorkerAnswer =
  | { readonly id: number; readonly kind: "preview"; readonly preview: RenderPreview }
  | { readonly id: number; readonly kind: "pdf"; readonly pdf: Uint8Array<ArrayBuffer> }
  | {
      readonly id: number
      readonly kind: "refused"
      readonly problems: ReadonlyArray<RenderProblem>
    }
  | { readonly id: number; readonly kind: "failed"; readonly reason: string }
