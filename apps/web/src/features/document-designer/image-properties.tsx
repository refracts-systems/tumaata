import { createSignal, Show, useContext } from "solid-js"
import { runRequest, ApiRuntime } from "../../shared/runtime.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { FormField } from "../../ui/primitives/form-field.tsx"
import { ChoiceField, LocalizedField, NumberField, Pair, PropertyGroup } from "./controls.tsx"
import { useSpeech } from "./language.ts"
import { type NodeOf, put } from "./model.ts"
import { addImage } from "./service.ts"
import { useDesigner } from "./state.ts"
import type { WordName } from "./words.ts"

/** The request carries the image as text, a third longer, and may not exceed 1 MiB. */
const maxImage = 700 * 1024

export function ImageProperties(props: {
  readonly node: NodeOf<"image">
  readonly onChange: (node: NodeOf<"image">, tag?: string) => void
}) {
  const designer = useDesigner()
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
        addImage({
          documentType: designer.contract.type,
          label: file.name.slice(0, 80),
          content,
        }),
      )

      designer.images.add(image, content)
      props.onChange({ ...props.node, image: image.name })
    } catch {
      setProblem("uploadRefused")
    } finally {
      setSending(false)
    }
  }

  return (
    <PropertyGroup title={t("image")}>
      <ChoiceField
        label={t("image")}
        value={props.node.image ?? ""}
        options={[
          { value: "", label: t("noImage") },
          ...designer.images.list().map(({ name, label }) => ({ value: name, label })),
        ]}
        onChange={(image) =>
          props.onChange(put(props.node, "image", image === "" ? undefined : image))
        }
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
      <Pair>
        <NumberField
          label={t("width")}
          min={1}
          max={420}
          value={props.node.wide}
          onChange={(wide) => props.onChange({ ...props.node, wide: wide ?? 40 })}
        />
        <NumberField
          label={t("height")}
          min={1}
          max={420}
          value={props.node.high}
          onChange={(high) => props.onChange({ ...props.node, high: high ?? 20 })}
        />
      </Pair>
      <ChoiceField
        label={t("fit")}
        value={props.node.fit}
        options={[
          { value: "contain", label: t("fitContain") },
          { value: "cover", label: t("fitCover") },
          { value: "stretch", label: t("fitStretch") },
        ]}
        onChange={(fit) => props.onChange({ ...props.node, fit })}
      />
      <LocalizedField
        label={t("alt")}
        value={props.node.alt}
        onChange={(alt) => props.onChange({ ...props.node, alt }, "alt")}
      />
    </PropertyGroup>
  )
}
