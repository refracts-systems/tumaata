import {
  accents,
  simpleLimits,
  simplePapers,
  type SimpleForm,
} from "../../../../../framework/foundation/document-template/mod.ts"
import { Show } from "solid-js"
import { simpleForm as styles } from "../../ui/foundations/simple-form.ts"
import { CheckField, ChoiceField, NumberField, Pair, PropertyGroup } from "./controls.tsx"
import { useSpeech } from "./language.ts"
import { useSimple } from "./simple-state.ts"
import type { WordName } from "./words.ts"

/** What holds for the whole form and has no block on the page to choose. */

const accentWords = {
  "#1d1d1b": "ink",
  "#a33925": "red",
  "#2e5a87": "blue",
  "#2e6b4a": "green",
  "#7a2e3d": "maroon",
  "#5a5f66": "grey",
} as const satisfies Record<(typeof accents)[number], WordName>

const change = () => {
  const editor = useSimple()

  return <Key extends "paper" | "look" | "lines" | "amounts">(
    key: Key,
    part: Partial<SimpleForm[Key]>,
  ) => editor.change((form) => ({ ...form, [key]: { ...form[key], ...part } }))
}

function LookSettings() {
  const editor = useSimple()
  const { t } = useSpeech()
  const set = change()
  const look = () => editor.form().look

  return (
    <PropertyGroup title={t("look")}>
      <ChoiceField
        label={t("style")}
        value={look().style}
        options={[
          { value: "clean", label: t("clean") },
          { value: "band", label: t("band") },
          { value: "ruled", label: t("ruled") },
        ]}
        onChange={(style) => set("look", { style })}
      />
      <ChoiceField
        label={t("accent")}
        value={look().accent}
        options={accents.map((value) => ({ value, label: t(accentWords[value]) }))}
        onChange={(accent) => set("look", { accent })}
      />
      <ChoiceField
        label={t("font")}
        value={look().font}
        options={[
          { value: "sans", label: "Noto Sans" },
          { value: "serif", label: "Noto Serif" },
          { value: "mono", label: "Noto Sans Mono" },
        ]}
        onChange={(font) => set("look", { font })}
      />
      <ChoiceField
        label={t("density")}
        value={look().density}
        options={[
          { value: "tight", label: t("tight") },
          { value: "normal", label: t("normal") },
          { value: "open", label: t("spacious") },
        ]}
        onChange={(density) => set("look", { density })}
      />
    </PropertyGroup>
  )
}

function PaperSettings() {
  const editor = useSimple()
  const { t } = useSpeech()
  const set = change()
  const paper = () => editor.form().paper

  return (
    <PropertyGroup title={t("paper")}>
      <ChoiceField
        label={t("size")}
        value={paper().size}
        options={simplePapers.map((value) => ({
          value,
          label: value === "Continuous" ? t("continuous") : value,
        }))}
        onChange={(size) => set("paper", { size })}
      />
      <Pair>
        <NumberField
          label={t("marginTop")}
          {...simpleLimits.top}
          value={paper().top}
          onChange={(top) => set("paper", top === undefined ? {} : { top })}
        />
        <NumberField
          label={t("marginBottom")}
          {...simpleLimits.bottom}
          value={paper().bottom}
          onChange={(bottom) => set("paper", bottom === undefined ? {} : { bottom })}
        />
      </Pair>
      <ChoiceField
        label={t("language")}
        value={editor.form().language}
        options={[
          { value: "id", label: t("languageId") },
          { value: "en", label: t("languageEn") },
          ...(editor.contract.language === undefined
            ? []
            : [{ value: "party" as const, label: t("languageParty") }]),
        ]}
        onChange={(language) => editor.change((form) => ({ ...form, language }))}
      />
    </PropertyGroup>
  )
}

function LineSettings() {
  const editor = useSimple()
  const { t } = useSpeech()
  const set = change()
  const form = () => editor.form()

  return (
    <PropertyGroup closed title={t("linesAndAmounts")}>
      <ChoiceField
        label={t("currency")}
        value={form().amounts.currency}
        options={[
          { value: "symbol", label: t("currencySymbol") },
          { value: "code", label: t("currencyCode") },
        ]}
        onChange={(currency) => set("amounts", { currency })}
      />
      <CheckField
        label={t("wholeAmounts")}
        checked={form().amounts.decimals === 0}
        onChange={(whole) => set("amounts", { decimals: whole ? 0 : 2 })}
      />
      <CheckField
        label={t("carried")}
        checked={form().lines.carry}
        onChange={(carry) => set("lines", { carry })}
      />
      <Show when={editor.frame.lines.note !== undefined}>
        <CheckField
          label={t("lineNotes")}
          checked={form().lines.note}
          onChange={(note) => set("lines", { note })}
        />
      </Show>
    </PropertyGroup>
  )
}

export function SimpleSettings() {
  const editor = useSimple()
  const { t } = useSpeech()

  return (
    <aside class={styles.aside} aria-label={t("wholeForm")}>
      <Show when={editor.mayDesign} fallback={<p>{t("viewOnly")}</p>}>
        <PaperSettings />
        <LookSettings />
        <LineSettings />
      </Show>
    </aside>
  )
}
