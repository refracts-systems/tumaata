import { createSignal, Show, useContext } from "solid-js"
import { ApiRuntime, runRequest } from "../../shared/runtime.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { FormField } from "../../ui/primitives/form-field.tsx"
import { ChoiceField } from "./controls.tsx"
import { useSpeech } from "./language.ts"
import type { createImages } from "./pages.ts"
import { addImage } from "./service.ts"
import type { WordName } from "./words.ts"

/** The request carries the image as text, a third longer, and may not exceed 1 MiB. */
const maxImage = 700 * 1024

/** Chooses one of the images of the document type, or adds one from the person's machine. */
export function ImageField(props: {
  readonly documentType: string
  readonly images: ReturnType<typeof createImages>
  readonly value: string | undefined
  readonly onChange: (image: string | undefined) => void
}) {
  const scope = useContext(ApiRuntime)
  const { t } = useSpeech()
  const [problem, setProblem] = createSignal<WordName | null>(null)
  const [sending, setSending] = createSignal(false)

  const upload = async (file: File | undefined) => {
    if (file === undefined) return
    setProblem(null)

    if (file.size > maxImage) {
      setProblem("uploadTooLarge")

      return
    }

    setSending(true)

    try {
      const content = new Uint8Array(await file.arrayBuffer())

      const image = await runRequest(
        scope,
        addImage({ documentType: props.documentType, label: file.name.slice(0, 80), content }),
      )

      props.images.add(image, content)
      props.onChange(image.name)
    } catch {
      setProblem("uploadRefused")
    } finally {
      setSending(false)
    }
  }

  return (
    <>
      <ChoiceField
        label={t("image")}
        value={props.value ?? ""}
        options={[
          { value: "", label: t("noImage") },
          ...props.images.list().map(({ name, label }) => ({ value: name, label })),
        ]}
        onChange={(image) => props.onChange(image === "" ? undefined : image)}
      />
      <FormField label={t("upload")}>
        {(control) => (
          <input
            {...control}
            type="file"
            accept="image/png,image/jpeg"
            disabled={sending()}
            onChange={(event) => void upload(event.currentTarget.files?.[0])}
          />
        )}
      </FormField>
      <Show when={problem()}>{(name) => <p role="alert">{t(name())}</p>}</Show>
      <Show when={sending()}>
        <p role="status" class={styles.note}>
          {t("saving")}
        </p>
      </Show>
    </>
  )
}
