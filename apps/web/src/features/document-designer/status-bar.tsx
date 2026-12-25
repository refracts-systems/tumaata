import { Show } from "solid-js"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { useSpeech } from "./language.ts"
import { usePartName } from "./names.ts"
import { useDesigner } from "./state.ts"

const rounded = (value: number) => String(Math.round(value * 10) / 10)

/** Where the pointer is, what is chosen and where it stands, and how the page is shown. */
export function StatusBar() {
  const designer = useDesigner()
  const { t } = useSpeech()
  const name = usePartName()
  const pages = () => designer.pages.preview()?.pages.length ?? 0

  const pathTo = (id: string | undefined): ReadonlyArray<string> => {
    const part = designer.parts().get(id ?? "")

    if (part === undefined) return []

    return [...pathTo(part.parent ?? undefined), name(part)]
  }

  const chosen = () => {
    const [first, another] = designer.selection()

    if (first === undefined) return t("nothingChosen")

    return another === undefined
      ? pathTo(first).join(" › ")
      : `${designer.selection().length} ${t("chosen")}`
  }

  const box = () => designer.rects().get(designer.selected()?.id ?? "")

  return (
    <footer class={styles.statusBar}>
      <span class={styles.statusPart}>
        {t("position")}{" "}
        <Show when={designer.view.cursor()} fallback="–">
          {(point) => `${rounded(point().x)}, ${rounded(point().y)} mm`}
        </Show>
      </span>
      <Show when={box()}>
        {(place) => (
          <span class={styles.statusPart}>
            X {rounded(place().x)} Y {rounded(place().y)} · {rounded(place().width)} ×{" "}
            {rounded(place().height)} mm
          </span>
        )}
      </Show>
      <span class={styles.statusPath}>{chosen()}</span>
      <span class={styles.barSpace} />
      <span class={styles.statusPart}>
        {pages()} {t("pageCount")}
      </span>
      <span class={styles.statusPart}>
        {designer.parts().size} {t("parts")}
      </span>
      <span class={styles.statusPart}>{Math.round(designer.view.scale() * 100)}%</span>
    </footer>
  )
}
