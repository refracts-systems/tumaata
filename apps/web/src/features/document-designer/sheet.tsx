import type { JSX } from "@solidjs/web"
import { createEffect, createSignal, onSettled, Show } from "solid-js"
import type { RenderPreview } from "../../../../../framework/platform/document-engine/mod.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { useSpeech } from "./language.ts"
import type { Rect } from "./model.ts"
import type { Pages } from "./pages.ts"

/** The pages the engine drew, on a desk that is as wide as the screen leaves it. */

/** Pixels in a millimetre at 100%. */
export const pixels = 96 / 25.4

export type Page = RenderPreview["pages"][number]

export const placeAt = (rect: Rect, scale: number): JSX.CSSProperties => ({
  left: `${rect.x * scale}px`,
  top: `${rect.y * scale}px`,
  width: `${rect.width * scale}px`,
  height: `${rect.height * scale}px`,
})

/** The page as an image, so nothing in it can run or clash with the application. */
export function PageImage(props: { readonly svg: string }) {
  const [url, setUrl] = createSignal<string | undefined>(undefined)

  createEffect(
    () => props.svg,
    (svg) => {
      const next = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }))
      setUrl(next)

      return () => URL.revokeObjectURL(next)
    },
  )

  return <img class={styles.sheetImage} src={url()} alt="" draggable="false" />
}

/** The width of the desk, which "fit width" follows. */
export const createWidth = () => {
  const [width, setWidth] = createSignal(800)
  let element: HTMLElement | undefined

  onSettled(() => {
    if (element === undefined) return undefined
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 800))
    observer.observe(element)

    return () => observer.disconnect()
  })

  return {
    width,
    ref: (next: HTMLElement) => {
      element = next
    },
  }
}

/** What stands on the desk while there is no page to show yet, or none to come. */
export function DrawnPages(props: { readonly pages: Pages; readonly children: JSX.Element }) {
  const { t } = useSpeech()

  return (
    <Show
      when={props.pages.status() !== "failed"}
      fallback={
        <div role="alert" class={styles.waiting}>
          <p>{t("engineFailed")}</p>
          <Button onClick={() => props.pages.retry()}>{t("retry")}</Button>
        </div>
      }
    >
      <Show
        when={(props.pages.preview()?.pages.length ?? 0) > 0}
        fallback={
          <p role="status" class={styles.waiting}>
            {t("loadingEngine")}
          </p>
        }
      >
        {props.children}
      </Show>
    </Show>
  )
}
