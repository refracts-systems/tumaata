import { ChoiceField, LocalizedField, NumberField, Pair, PropertyGroup } from "./controls.tsx"
import { ImageField } from "./image-field.tsx"
import { useSpeech } from "./language.ts"
import { type NodeOf, put } from "./model.ts"
import { useDesigner } from "./state.ts"

export function ImageProperties(props: {
  readonly node: NodeOf<"image">
  readonly onChange: (node: NodeOf<"image">, tag?: string) => void
}) {
  const designer = useDesigner()
  const { t } = useSpeech()

  return (
    <PropertyGroup title={t("image")}>
      <ImageField
        documentType={designer.contract.type}
        images={designer.images}
        value={props.node.image}
        onChange={(image) => props.onChange(put(props.node, "image", image))}
      />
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
