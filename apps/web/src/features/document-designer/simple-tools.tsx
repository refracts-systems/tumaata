import type { JSX } from "@solidjs/web"
import { Match, Show, Switch } from "solid-js"
import {
  type LocalizedText,
  printedColumns,
  type SimpleClosing,
  simpleLimits,
} from "../../../../../framework/foundation/document-template/mod.ts"
import { formDesigner } from "../../ui/foundations/form-designer.ts"
import { layout } from "../../ui/foundations/layout.ts"
import { Button } from "../../ui/primitives/button.tsx"
import {
  AreaField,
  CheckField,
  ChoiceField,
  LocalizedField,
  NumberField,
  TextField,
} from "./controls.tsx"
import { ImageField } from "./image-field.tsx"
import { useSpeech } from "./language.ts"
import { put } from "./model.ts"
import { type Block, nextShown, withItem } from "./simple-blocks.ts"
import { useSimple } from "./simple-state.ts"
import { objectWords } from "./words.ts"

/** The tools of the block a person chose on the page. Each block has only a few. */

/** The words of a block in the languages the form prints. */
function Words(props: {
  readonly label: string
  readonly value: LocalizedText
  readonly maxLength: number
  readonly onChange: (value: LocalizedText) => void
}) {
  const editor = useSimple()
  const { t } = useSpeech()

  return (
    <>
      <AreaField
        label={props.label}
        maxLength={props.maxLength}
        value={props.value.id}
        onChange={(id) => props.onChange({ ...props.value, id })}
      />
      <Show when={editor.form().language !== "id"}>
        <AreaField
          label={`${props.label}: ${t("languageEn")}`}
          maxLength={props.maxLength}
          value={props.value.en}
          onChange={(en) =>
            props.onChange(en === "" ? { id: props.value.id } : { ...props.value, en })
          }
        />
      </Show>
    </>
  )
}

function OwnWords(props: { readonly name: "head" | "note" | "terms" }) {
  const editor = useSimple()
  const { t } = useSpeech()
  const labels = { head: "headText", note: "closingNote", terms: "terms" } as const

  return (
    <Words
      label={t(labels[props.name])}
      maxLength={props.name === "terms" ? 3000 : 500}
      value={editor.form()[props.name]}
      onChange={(words) => editor.change((form) => ({ ...form, [props.name]: words }), props.name)}
    />
  )
}

function LogoTools() {
  const editor = useSimple()
  const { t } = useSpeech()
  const logo = () => editor.form().logo

  return (
    <>
      <ImageField
        documentType={editor.contract.type}
        images={editor.images}
        value={logo().image}
        onChange={(image) =>
          editor.change((form) => {
            const { size, at } = form.logo

            return { ...form, logo: image === undefined ? { size, at } : { size, at, image } }
          })
        }
      />
      <ChoiceField
        label={t("size")}
        value={logo().size}
        options={[
          { value: "small", label: t("small") },
          { value: "medium", label: t("medium") },
          { value: "large", label: t("large") },
        ]}
        onChange={(size) => editor.change((form) => ({ ...form, logo: { ...form.logo, size } }))}
      />
      <ChoiceField
        label={t("logoPlace")}
        value={logo().at}
        options={[
          { value: "beside", label: t("besideName") },
          { value: "above", label: t("aboveName") },
        ]}
        onChange={(at) => editor.change((form) => ({ ...form, logo: { ...form.logo, at } }))}
      />
    </>
  )
}

/** The place in the order, for whoever does not drag. */
function Order(props: {
  readonly block: Block
  readonly back: boolean
  readonly on: boolean
  readonly sideways?: boolean
}) {
  const editor = useSimple()
  const { t } = useSpeech()

  return (
    <>
      <Button size="sm" disabled={!props.back} onClick={() => editor.step(props.block, -1)}>
        {t(props.sideways === true ? "moveLeft" : "moveUp")}
      </Button>
      <Button size="sm" disabled={!props.on} onClick={() => editor.step(props.block, 1)}>
        {t(props.sideways === true ? "moveRight" : "moveDown")}
      </Button>
    </>
  )
}

function OwnName(props: { readonly place: "facts" | "columns"; readonly index: number }) {
  const editor = useSimple()
  const { t } = useSpeech()

  const rename = (label: LocalizedText | undefined) =>
    editor.change((form) => {
      const items = withItem(form[props.place], props.index, (item) =>
        put(item, "label", label === undefined || label.id.trim() === "" ? undefined : label),
      )

      return { ...form, [props.place]: items }
    }, `name:${props.place}:${props.index}`)

  return (
    <LocalizedField
      label={t("printedName")}
      value={editor.labelOf(props.place, props.index)}
      onChange={rename}
    />
  )
}

function FactTools(props: { readonly index: number }) {
  const editor = useSimple()
  const { t } = useSpeech()

  return (
    <>
      <CheckField
        label={t("printed")}
        checked={editor.form().facts[props.index]?.shown === true}
        onChange={(shown) =>
          editor.change((form) => ({
            ...form,
            facts: withItem(form.facts, props.index, (fact) => ({ ...fact, shown })),
          }))
        }
      />
      <OwnName place="facts" index={props.index} />
      <div class={layout.actionRow}>
        <Order
          block={{ kind: "facts", index: props.index }}
          back={props.index > 0}
          on={props.index < editor.form().facts.length - 1}
        />
      </div>
    </>
  )
}

function ColumnTools(props: { readonly index: number }) {
  const editor = useSimple()
  const { t } = useSpeech()
  const printed = () => printedColumns({ ...editor, form: editor.form() })
  const width = () => printed().find(({ index }) => index === props.index)?.width ?? null

  return (
    <>
      <OwnName place="columns" index={props.index} />
      <Show when={width()} fallback={<p class={formDesigner.note}>{t("takesRest")}</p>}>
        {(taken) => (
          <NumberField
            label={t("width")}
            min={simpleLimits.column.min}
            max={simpleLimits.column.max}
            value={taken()}
            onChange={(value) =>
              editor.change((form) => ({
                ...form,
                columns: withItem(form.columns, props.index, (column) => ({
                  ...column,
                  ...(value === undefined ? undefined : { width: value }),
                })),
              }))
            }
          />
        )}
      </Show>
      <div class={layout.actionRow}>
        <Order
          sideways
          block={{ kind: "columns", index: props.index }}
          back={nextShown(editor.form(), props.index, -1) !== undefined}
          on={nextShown(editor.form(), props.index, 1) !== undefined}
        />
        <Button
          size="sm"
          disabled={printed().length <= 2}
          onClick={() => {
            editor.choose(null)
            editor.showColumn(props.index, false)
          }}
        >
          {t("hide")}
        </Button>
      </div>
    </>
  )
}

type Signature = Extract<SimpleClosing, { readonly kind: "signature" }>

function SignatureTools(props: {
  readonly value: Signature
  readonly onChange: (value: Signature) => void
}) {
  const { t } = useSpeech()

  return (
    <>
      <LocalizedField
        label={t("role")}
        value={props.value.role}
        onChange={(role) => props.onChange({ ...props.value, role })}
      />
      <ChoiceField
        label={t("signedFor")}
        value={props.value.party}
        options={[
          { value: "sender", label: t("sender") },
          { value: "receiver", label: t("receiver") },
        ]}
        onChange={(party) => props.onChange({ ...props.value, party })}
      />
      <TextField
        label={t("signer")}
        maxLength={80}
        placeholder={t("signerPlaceholder")}
        value={props.value.name}
        onChange={(name) => props.onChange({ ...props.value, name })}
      />
    </>
  )
}

const fresh = {
  text: { kind: "text", text: { id: "Teks", en: "Text" } },
  signature: {
    kind: "signature",
    role: { id: "Hormat kami", en: "Sincerely" },
    party: "sender",
    name: "",
  },
  blank: { kind: "blank" },
} as const satisfies Record<SimpleClosing["kind"], SimpleClosing>

function ClosingTools(props: { readonly index: number }) {
  const editor = useSimple()
  const { t, say } = useSpeech()
  const closing = () => editor.form().closing[props.index]

  const text = () => {
    const now = closing()

    return now?.kind === "text" ? now : undefined
  }

  const signature = () => {
    const now = closing()

    return now?.kind === "signature" ? now : undefined
  }

  const put = (next: SimpleClosing) =>
    editor.change(
      (form) => ({ ...form, closing: withItem(form.closing, props.index, () => next) }),
      `closing:${props.index}`,
    )

  return (
    <>
      <ChoiceField
        label={t("content")}
        value={closing()?.kind ?? "blank"}
        options={[
          { value: "signature", label: t("signature") },
          { value: "text", label: say(objectWords.text) },
          { value: "blank", label: t("blank") },
        ]}
        onChange={(kind) => put(fresh[kind])}
      />
      <Show when={text()}>
        {(now) => (
          <Words
            label={say(objectWords.text)}
            maxLength={400}
            value={now().text}
            onChange={(words) => put({ kind: "text", text: words })}
          />
        )}
      </Show>
      <Show when={signature()}>{(now) => <SignatureTools value={now()} onChange={put} />}</Show>
      <div class={layout.actionRow}>
        <Order
          sideways
          block={{ kind: "closing", index: props.index }}
          back={props.index > 0}
          on={props.index < editor.form().closing.length - 1}
        />
        <Button
          size="sm"
          onClick={() => {
            editor.choose(null)
            editor.change((form) => ({ ...form, closing: form.closing.toSpliced(props.index, 1) }))
          }}
        >
          {t("remove")}
        </Button>
      </div>
    </>
  )
}

function WordsTools() {
  const editor = useSimple()
  const { t } = useSpeech()

  return (
    <CheckField
      label={t("printed")}
      checked={editor.form().words}
      onChange={(words) => editor.change((form) => ({ ...form, words }))}
    />
  )
}

function TitleTools() {
  const editor = useSimple()
  const { t } = useSpeech()

  return (
    <LocalizedField
      label={t("documentTitle")}
      value={editor.form().title}
      onChange={(title) => editor.change((form) => ({ ...form, title }), "title")}
    />
  )
}

export function BlockTools(props: { readonly block: Block }): JSX.Element {
  const { t } = useSpeech()

  const at = (kind: Block["kind"]) =>
    props.block.kind === kind && "index" in props.block ? { index: props.block.index } : undefined

  return (
    <Switch fallback={<p class={formDesigner.note}>{t("dataOnly")}</p>}>
      <Match when={props.block.kind === "logo"}>
        <LogoTools />
      </Match>
      <Match when={props.block.kind === "title"}>
        <TitleTools />
      </Match>
      <Match when={props.block.kind === "head"}>
        <OwnWords name="head" />
      </Match>
      <Match when={props.block.kind === "note"}>
        <OwnWords name="note" />
      </Match>
      <Match when={props.block.kind === "terms"}>
        <OwnWords name="terms" />
      </Match>
      <Match when={props.block.kind === "words"}>
        <WordsTools />
      </Match>
      <Match when={at("facts")}>{(fact) => <FactTools index={fact().index} />}</Match>
      <Match when={at("columns")}>{(column) => <ColumnTools index={column().index} />}</Match>
      <Match when={at("closing")}>{(column) => <ClosingTools index={column().index} />}</Match>
    </Switch>
  )
}
