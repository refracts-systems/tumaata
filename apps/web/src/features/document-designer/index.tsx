import { createEffect, createSignal, onSettled, Show, useContext } from "solid-js"
import { ApiRuntime } from "../../shared/runtime.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { DesignerScreen } from "./designer.tsx"
import { FormsHome, Waiting } from "./home.tsx"
import { createSpeech, SpeechContext, useSpeech } from "./language.ts"
import {
  createDocumentsQuery,
  createFieldsQuery,
  loadTemplate,
  type OpenTemplate,
} from "./queries.ts"

interface Opened {
  readonly documentType: string
  readonly id: string
}

/** Reads the form afresh, then hands it to the designer, which owns it until it is left. */
function FormLoader(props: Opened & { readonly onLeave: () => void }) {
  const scope = useContext(ApiRuntime)
  const { t } = useSpeech()
  const documentType = props.documentType
  const documents = createDocumentsQuery(scope)
  const fields = createFieldsQuery(scope, documentType)
  const [opened, setOpened] = createSignal<OpenTemplate | null>(null)
  const [failed, setFailed] = createSignal(false)
  const rights = () => documents.data?.find((one) => one.documentType === documentType)

  onSettled(() => {
    const ending = new AbortController()
    loadTemplate(scope, documentType, props.id, ending.signal).then(setOpened, () => {
      if (!ending.signal.aborted) setFailed(true)
    })

    return () => ending.abort()
  })

  return (
    <Show
      when={!failed()}
      fallback={
        <div class={styles.home}>
          <p role="alert">{t("notLoaded")}</p>
          <div>
            <Button onClick={() => props.onLeave()}>{t("backToList")}</Button>
          </div>
        </div>
      }
    >
      <Show
        when={opened()}
        keyed
        fallback={
          <p role="status" class={styles.waiting}>
            {t("loading")}
          </p>
        }
      >
        {({ stored, images }) => (
          <Show when={fields.data} keyed>
            {(data) => (
              <DesignerScreen
                form={{
                  fields: data,
                  stored,
                  images,
                  mayDesign: rights()?.mayDesign === true,
                  mayPublish: rights()?.mayPublish === true,
                }}
                onLeave={props.onLeave}
              />
            )}
          </Show>
        )}
      </Show>
    </Show>
  )
}

/** The form designer (ADR-0235). It stands alone, without the application shell. */
export default function DocumentDesigner() {
  const [open, setOpen] = createSignal<Opened | null>(null)
  const speech = createSpeech()

  // Dialogs stand outside this page, so the document carries its language.
  createEffect(speech.language, (language) => {
    const before = document.documentElement.lang
    document.documentElement.lang = language

    return () => {
      document.documentElement.lang = before
    }
  })

  return (
    <SpeechContext value={speech}>
      <main id="main" class={styles.page}>
        <Show
          when={open()}
          keyed
          fallback={<FormsHome onOpen={(documentType, id) => setOpen({ documentType, id })} />}
        >
          {(form) => (
            <Waiting>
              <FormLoader {...form} onLeave={() => setOpen(null)} />
            </Waiting>
          )}
        </Show>
      </main>
    </SpeechContext>
  )
}
