import type { JSX } from "@solidjs/web"
import { createEffect, createSignal, Show } from "solid-js"
import { PrintRefused } from "../../shared/document-engine/client.ts"
import { PdfView } from "../../shared/document-engine/pdf-view.tsx"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { DockTabs } from "../../ui/primitives/dock-tabs.tsx"
import { Canvas } from "./canvas.tsx"
import { useSpeech } from "./language.ts"
import { useDesigner } from "./state.ts"
import { desks } from "./view.ts"
import type { WordName } from "./words.ts"

/** The middle of the workbench: the pages, the finished PDF, or the form as a file. */

/** The sample as the PDF that would print, or the reason it would not. */
function PdfDesk(props: { readonly name: string }) {
  const designer = useDesigner()
  const { t } = useSpeech()
  const [pdf, setPdf] = createSignal<Uint8Array<ArrayBuffer> | null>(null)
  const [failure, setFailure] = createSignal<WordName | null>(null)

  createEffect(
    () => designer.pages.job(),
    (job) => {
      let wanted = true
      setPdf(null)
      setFailure(null)

      designer.engine.pdf(job).then(
        (bytes) => {
          if (wanted) setPdf(bytes)
        },
        (error: Error) => {
          if (wanted) setFailure(error instanceof PrintRefused ? "publishBlocked" : "engineFailed")
        },
      )

      return () => {
        wanted = false
      }
    },
  )

  return (
    <div class={styles.pdfDesk}>
      <Show when={failure()}>{(word) => <p role="alert">{t(word())}</p>}</Show>
      <Show
        when={pdf()}
        fallback={
          <Show when={failure() === null}>
            <p role="status">{t("loading")}</p>
          </Show>
        }
      >
        {(bytes) => (
          <PdfView
            fill
            pdf={bytes()}
            title={props.name}
            download={t("download")}
            noViewer={t("noViewer")}
            fileName={`${props.name}.pdf`}
          />
        )}
      </Show>
    </div>
  )
}

/** The chosen parts, or the whole form, as they stand in the file. It is only to read. */
function SourceDesk() {
  const designer = useDesigner()
  const { t } = useSpeech()
  const [copied, setCopied] = createSignal(false)

  const source = () => {
    const chosen = designer.selection().flatMap((id) => designer.parts().get(id)?.value ?? [])
    const [only, another] = chosen
    const shown = only === undefined ? designer.template() : another === undefined ? only : chosen

    return JSON.stringify(shown, undefined, 2)
  }

  const copy = async () => {
    await navigator.clipboard.writeText(source())
    setCopied(true)
  }

  return (
    <div class={styles.sourceDesk} role="region" tabindex="0" aria-label={t("source")}>
      <div class={styles.pdfDesk}>
        <p class={styles.note}>{t("sourceNote")}</p>
        <div class={styles.actions}>
          <Button size="compact" onClick={() => void copy()}>
            {t("copySource")}
          </Button>
          <span role="status" class={styles.note}>
            {copied() ? t("copied") : ""}
          </span>
        </div>
      </div>
      <pre class={styles.source}>{source()}</pre>
    </div>
  )
}

function MastersDesk() {
  const designer = useDesigner()
  const { t } = useSpeech()
  const none = () => designer.template().sections.every((section) => section.masters.length === 0)

  return (
    <>
      <Show when={none()}>
        <div class={styles.notice}>
          <p class={styles.note}>{t("noMaster")}</p>
          <Show when={designer.mayDesign}>
            <Button size="compact" onClick={() => designer.addMaster(t("masterName"))}>
              {t("addMaster")}
            </Button>
          </Show>
        </div>
      </Show>
      <Canvas />
    </>
  )
}

export function Desk(props: { readonly name: string }) {
  const designer = useDesigner()
  const { t } = useSpeech()

  const contents = {
    design: () => <Canvas />,
    masters: () => <MastersDesk />,
    pdf: () => <PdfDesk name={props.name} />,
    source: () => <SourceDesk />,
  } satisfies Record<string, () => JSX.Element>

  return (
    <DockTabs
      bare
      label={t("desk")}
      value={designer.view.desk()}
      onChange={(value) => {
        const desk = desks.find((one) => one === value)

        if (desk !== undefined) designer.open(desk)
      }}
      items={desks.map((desk) => ({ value: desk, label: t(desk), content: contents[desk] }))}
    />
  )
}
