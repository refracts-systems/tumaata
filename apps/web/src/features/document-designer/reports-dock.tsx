import { createMemo, For, Show } from "solid-js"
import type { FormTemplate } from "../../../../../framework/foundation/document-template/mod.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { DockTabs } from "../../ui/primitives/dock-tabs.tsx"
import { type Binding, bindingsOf, sampleOf } from "./bindings.ts"
import { useSpeech } from "./language.ts"
import type { Part } from "./model.ts"
import { usePartName } from "./names.ts"
import type { Problem } from "./pages.ts"
import { useDesigner } from "./state.ts"
import { type Step, stepBetween } from "./steps.ts"
import { problemWords, type WordName } from "./words.ts"

/** The reports under the page: what would not print, which part reads which field, the history. */

/** What would not print whole, over every sample, with the way to the part that causes it. */
function ProblemsTab() {
  const designer = useDesigner()
  const { t, say } = useSpeech()
  const name = usePartName()

  const sampleName = (wanted: string) => {
    const sample = designer.contract.samples.find((one) => one.name === wanted)

    return sample === undefined ? wanted : say(sample.label)
  }

  const open = (problem: Problem) => {
    if (problem.sample !== undefined) designer.pages.setSample(problem.sample)
    designer.reveal(problem.node)
  }

  const partName = (id: string | null) => {
    const part = designer.parts().get(id ?? "")

    return part === undefined ? id : name(part)
  }

  const detail = (problem: Problem) =>
    [
      problem.detail,
      partName(problem.node),
      problem.sample === undefined ? null : `${t("inSample")}: ${sampleName(problem.sample)}`,
    ]
      .filter(Boolean)
      .join(" · ")

  return (
    <Show
      when={designer.problems().length > 0}
      fallback={
        <p role="status" class={styles.note}>
          {designer.pages.checked() ? t("noProblems") : t("checking")}
        </p>
      }
    >
      <ul class={styles.list}>
        <For each={designer.problems()}>
          {(problem) => (
            <li>
              <button
                type="button"
                class={[styles.row, styles.resting]}
                onClick={() => open(problem)}
              >
                {say(problemWords[problem.kind])}{" "}
                <span class={styles.rowDetail}>{detail(problem)}</span>
              </button>
            </li>
          )}
        </For>
      </ul>
    </Show>
  )
}

function BindingsTab() {
  const designer = useDesigner()
  const { t, say } = useSpeech()
  const name = usePartName()
  const bindings = createMemo(() => bindingsOf(designer.parts()))

  const fieldName = ({ part, field, lists }: Binding) => {
    const own = designer.choices(part, lists.at(-1)).find((one) => one.path === field)

    return own === undefined ? field : say(own.label)
  }

  const valueOf = (binding: Binding) => {
    const value = sampleOf(designer.contract, designer.pages.sample(), binding)

    if (Array.isArray(value)) return `${value.length} ${t("rowsCount")}`

    return String(value ?? "") || t("noValue")
  }

  const partOf = (binding: Binding) => {
    const part = designer.parts().get(binding.part)

    return part === undefined ? binding.part : name(part)
  }

  return (
    <Show when={bindings().length > 0} fallback={<p class={styles.note}>{t("noBindings")}</p>}>
      <ul class={styles.list}>
        <For each={bindings()} keyed={false}>
          {(binding) => (
            <li>
              <button
                type="button"
                class={[styles.row, styles.resting, styles.report]}
                onClick={() => designer.select([binding().part])}
              >
                <span class={styles.reportName}>{partOf(binding())}</span>
                <span class={styles.tileName}>
                  {fieldName(binding())} <span class={styles.rowDetail}>{valueOf(binding())}</span>
                </span>
              </button>
            </li>
          )}
        </For>
      </ul>
    </Show>
  )
}

const stepWords: Record<Step["kind"], WordName> = {
  added: "added",
  removed: "removed",
  changed: "edited",
  moved: "moved",
  form: "formChanged",
}

/** Every step since the form was opened. Choosing one goes back, or forward again, to it. */
function HistoryTab() {
  const designer = useDesigner()
  const { t } = useSpeech()
  const name = usePartName()

  const partsName = (parts: ReadonlyArray<Part>) => {
    const [only, another] = parts

    if (only === undefined) return ""

    return another === undefined ? name(only) : `${parts.length} ${t("parts")}`
  }

  const describe = (before: FormTemplate | undefined, after: FormTemplate) => {
    if (before === undefined) return t("opened")
    const { kind, parts } = stepBetween(before, after)

    return `${t(stepWords[kind])} ${partsName(parts)}`.trim()
  }

  return (
    <ol class={styles.list}>
      <For each={designer.steps()}>
        {(step, index) => (
          <li>
            <button
              type="button"
              class={[styles.row, designer.step() === index() ? styles.current : styles.resting]}
              aria-current={designer.step() === index() ? "step" : undefined}
              onClick={() => designer.goTo(index())}
            >
              {index() + 1}. {describe(designer.steps()[index() - 1], step)}
            </button>
          </li>
        )}
      </For>
    </ol>
  )
}

export function ReportsDock() {
  const designer = useDesigner()
  const { t } = useSpeech()
  const count = () => designer.problems().length

  return (
    <DockTabs
      label={t("reports")}
      items={[
        {
          value: "problems",
          label: count() === 0 ? t("problems") : `${t("problems")} (${count()})`,
          content: () => <ProblemsTab />,
        },
        { value: "bindings", label: t("bindings"), content: () => <BindingsTab /> },
        { value: "history", label: t("history"), content: () => <HistoryTab /> },
      ]}
    />
  )
}
