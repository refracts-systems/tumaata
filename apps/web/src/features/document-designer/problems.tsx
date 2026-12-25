import { For, Show } from "solid-js"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { typography } from "../../ui/foundations/typography.ts"
import { useSpeech } from "./language.ts"
import { type Problem, useDesigner } from "./state.ts"
import { problemWords } from "./words.ts"

/** What would not print whole, over every sample, with the way to the part that causes it. */
export function ProblemsPanel() {
  const designer = useDesigner()
  const { t, say } = useSpeech()

  const sampleName = (name: string) => {
    const sample = designer.contract.samples.find((one) => one.name === name)

    return sample === undefined ? name : say(sample.label)
  }

  const open = (problem: Problem) => {
    if (problem.sample !== undefined) designer.pages.setSample(problem.sample)
    designer.reveal(problem.node)
  }

  const detail = (problem: Problem) =>
    [
      problem.detail,
      problem.node,
      problem.sample === undefined ? null : `${t("inSample")}: ${sampleName(problem.sample)}`,
    ]
      .filter(Boolean)
      .join(" · ")

  return (
    <section class={styles.problems} aria-labelledby="designer-problems">
      <h2 id="designer-problems" class={typography.label}>
        {t("problems")}
        <Show when={designer.problems().length > 0}> ({designer.problems().length})</Show>
      </h2>
      <Show
        when={designer.problems().length > 0}
        fallback={
          <p role="status" class={styles.note}>
            {designer.pages.checked() ? t("noProblems") : t("checking")}
          </p>
        }
      >
        <ul class={styles.problemList}>
          <For each={designer.problems()}>
            {(problem) => (
              <li>
                <button type="button" class={styles.row} onClick={() => open(problem)}>
                  {say(problemWords[problem.kind])}{" "}
                  <span class={styles.rowDetail}>{detail(problem)}</span>
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </section>
  )
}
