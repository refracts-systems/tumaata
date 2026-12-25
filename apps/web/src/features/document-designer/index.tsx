import { createEffect, createSignal, lazy, onSettled, Show, useContext } from "solid-js"
import { isSimple } from "../../../../../framework/foundation/document-template/mod.ts"
import { ApiRuntime } from "../../shared/runtime.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { Button } from "../../ui/primitives/button.tsx"
import type { Clip } from "./clip.ts"
import { FormsHome, Waiting } from "./home.tsx"
import { createSpeech, SpeechContext, useSpeech } from "./language.ts"
import {
  createDocumentsQuery,
  createFieldsQuery,
  loadTemplate,
  type OpenTemplate,
} from "./queries.ts"
import type { StoredTemplate, TemplateFields, TemplateImage } from "./service.ts"
import type { Clipboard } from "./state.ts"

// A person opens one of the two at a time, so each loads by itself.
const AdvancedScreen = lazy(async () => ({
  default: (await import("./designer.tsx")).DesignerScreen,
}))

const SimpleScreen = lazy(async () => ({
  default: (await import("./simple-screen.tsx")).SimpleScreen,
}))

/** The form that is open; the address names it, so that a link leads to it. */
export interface Opened {
  readonly documentType: string
  readonly id: string
}

interface LoadedForm {
  readonly fields: TemplateFields
  readonly stored: StoredTemplate
  readonly images: ReadonlyArray<TemplateImage>
  readonly mayDesign: boolean
  readonly mayPublish: boolean
}

interface Around {
  readonly clipboard: Clipboard
  readonly onLeave: () => void
  readonly onOpen: (id: string) => void
}

/** A form opens on the screen of its level, and on no other (ADR-0237). */
function OpenedForm(props: Around & { readonly form: LoadedForm }) {
  const { form, clipboard, onLeave, onOpen } = props
  const { draft } = form.stored

  return isSimple(draft) ? (
    <SimpleScreen form={{ ...form, start: draft }} onLeave={onLeave} onOpen={onOpen} />
  ) : (
    <AdvancedScreen form={{ ...form, clipboard, template: draft }} onLeave={onLeave} />
  )
}

/** Reads the form afresh, then hands it to the designer, which owns it until it is left. */
function FormLoader(props: Opened & Around) {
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
              <OpenedForm
                {...props}
                form={{
                  fields: data,
                  stored,
                  images,
                  mayDesign: rights()?.mayDesign === true,
                  mayPublish: rights()?.mayPublish === true,
                }}
              />
            )}
          </Show>
        )}
      </Show>
    </Show>
  )
}

/** The form designer (ADR-0235). It stands alone, without the application shell. */
export default function DocumentDesigner(props: {
  readonly opened: Opened | null
  readonly onOpen: (form: Opened | null) => void
}) {
  const [clip, keep] = createSignal<Clip | null>(null)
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
          when={props.opened}
          keyed
          fallback={<FormsHome onOpen={(documentType, id) => props.onOpen({ documentType, id })} />}
        >
          {(form) => (
            <Waiting>
              <FormLoader
                {...form}
                clipboard={{ clip, keep }}
                onLeave={() => props.onOpen(null)}
                onOpen={(id) => props.onOpen({ documentType: form.documentType, id })}
              />
            </Waiting>
          )}
        </Show>
      </main>
    </SpeechContext>
  )
}
