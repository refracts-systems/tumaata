import { createEffect, createSignal, Show } from "solid-js"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"

/**
 * A PDF the engine made, in the browser's own viewer, which prints and saves it. A browser without
 * one, as on many phones, would download the file unasked, so it gets the link alone.
 */
export function PdfView(props: {
  readonly pdf: Uint8Array<ArrayBuffer>
  readonly title: string
  readonly download: string
  readonly fileName: string
  /** What to say when this browser shows no PDF in a page. */
  readonly noViewer: string
  /** Takes the room there is, instead of the height of a page in a dialog. */
  readonly fill?: boolean
}) {
  const [url, setUrl] = createSignal<string | undefined>(undefined)

  createEffect(
    () => props.pdf,
    (pdf) => {
      const next = URL.createObjectURL(new Blob([pdf], { type: "application/pdf" }))
      setUrl(next)

      return () => URL.revokeObjectURL(next)
    },
  )

  return (
    <Show when={url()}>
      {(href) => (
        <>
          <Show when={navigator.pdfViewerEnabled} fallback={<p>{props.noViewer}</p>}>
            <iframe
              class={props.fill ? styles.pdfFill : styles.pdf}
              src={href()}
              title={props.title}
            />
          </Show>
          <a href={href()} download={props.fileName}>
            {props.download}
          </a>
        </>
      )}
    </Show>
  )
}
