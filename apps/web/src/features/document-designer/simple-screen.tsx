import { createSignal, For, onSettled, Show, useContext } from "solid-js"
import {
  isSimple,
  type SimpleForm,
} from "../../../../../framework/foundation/document-template/mod.ts"
import { getTemplateImage } from "../../shared/document-engine/printed-form.ts"
import { ApiRuntime, runRequest } from "../../shared/runtime.ts"
import { formDesigner } from "../../ui/foundations/form-designer.ts"
import { layout } from "../../ui/foundations/layout.ts"
import { simpleForm as styles } from "../../ui/foundations/simple-form.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { Dialog, DialogCloseButton } from "../../ui/primitives/dialog.tsx"
import { Input } from "../../ui/primitives/input.tsx"
import { VisuallyHidden } from "../../ui/primitives/visually-hidden.tsx"
import { CheckField, ChoiceField, TextField } from "./controls.tsx"
import { type AskedProps, LeaveDialog, PublishDialog, StorageStatus } from "./dialogs.tsx"
import { useSpeech } from "./language.ts"
import type { Problem } from "./pages.ts"
import type { StoredTemplate } from "./service.ts"
import { SimpleSettings } from "./simple-settings.tsx"
import { SimpleSheet } from "./simple-sheet.tsx"
import { createSimpleEditor, SimpleContext, type SimpleInput, useSimple } from "./simple-state.ts"
import { SourceDialog } from "./source-dialog.tsx"
import { createStorage, guardChanges, type Storage } from "./storage.ts"
import { UseFormDialog } from "./use-form.tsx"
import { problemWords } from "./words.ts"

/** The screen of a simple form (ADR-0237): the page that prints, set in place. */

export interface SimpleScreenProps {
  readonly form: Omit<SimpleInput, "loadImage"> & {
    readonly stored: StoredTemplate
    readonly start: SimpleForm
    readonly mayPublish: boolean
  }
  readonly onLeave: () => void
  /** Opens another form, such as the advanced one that was just made from this one. */
  readonly onOpen: (id: string) => void
}

type Question = "publish" | "leave" | "develop" | "source"

/** Where this form stands between simple and advanced, and the one way on. */
function LevelPath(props: { readonly mayDesign: boolean; readonly onDevelop: () => void }) {
  const { t } = useSpeech()

  return (
    <div class={styles.path}>
      <ol class={styles.steps} aria-label={t("level")}>
        <li class={styles.stepHere} aria-current="step">
          1. {t("simple")}
        </li>
        <li aria-hidden="true">→</li>
        <li class={styles.step}>2. {t("advanced")}</li>
      </ol>
      <p class={styles.pathNote}>{t("simpleNote")}</p>
      <Show when={props.mayDesign}>
        <Button size="sm" onClick={() => props.onDevelop()}>
          {t("develop")}
        </Button>
      </Show>
    </div>
  )
}

function DevelopDialog(props: {
  readonly storage: Storage
  readonly asked: AskedProps
  readonly onMade: (id: string) => void
}) {
  const { t } = useSpeech()
  const [name, setName] = createSignal("")

  return (
    <Dialog
      open={props.asked.open}
      onOpenChange={(open) => {
        if (open) setName("")
        props.asked.onOpenChange(open)
      }}
      title={t("developAsk")}
      description={t("developNote")}
      footer={
        <>
          <DialogCloseButton label={t("cancel")} />
          <DialogCloseButton
            label={t("developDo")}
            variant="primary"
            onClick={() =>
              void props.storage.develop(
                name().trim() === "" ? defaultName(props.storage.name(), t("advanced")) : name(),
                props.onMade,
              )
            }
          />
        </>
      }
    >
      <TextField
        label={t("developName")}
        maxLength={80}
        placeholder={defaultName(props.storage.name(), t("advanced"))}
        value={name()}
        onChange={setName}
      />
    </Dialog>
  )
}

const defaultName = (name: string, level: string) => `${name.trim().slice(0, 60)} (${level})`

function SimpleBar(props: {
  readonly storage: Storage
  readonly mayPublish: boolean
  readonly onAsk: (question: Question) => void
}) {
  const editor = useSimple()
  const { t, language, change } = useSpeech()

  return (
    <div class={styles.bar}>
      <Button variant="ghost" size="sm" onClick={() => props.onAsk("leave")}>
        {t("backToList")}
      </Button>
      <div class={styles.name}>
        <Input
          aria-label={t("formName")}
          maxlength={80}
          disabled={!editor.mayDesign}
          value={props.storage.name()}
          onInput={(event) => props.storage.setName(event.currentTarget.value)}
        />
      </div>
      <StorageStatus storage={props.storage} mayDesign={editor.mayDesign} />
      <span class={formDesigner.barSpace} />
      <Button
        variant="ghost"
        size="sm"
        lang={language() === "id" ? "en" : "id"}
        onClick={() => change(language() === "id" ? "en" : "id")}
      >
        {t("otherLanguage")}
      </Button>
      <Button variant="ghost" size="sm" onClick={() => props.onAsk("source")}>
        {t("formSource")}
      </Button>
      <Show when={props.storage.published()}>
        {(version) => (
          <UseFormDialog documentType={props.storage.documentType} versionId={version().id} />
        )}
      </Show>
      <Show when={editor.mayDesign}>
        <Button
          size="sm"
          loading={props.storage.busy()}
          disabled={!props.storage.maySave()}
          onClick={() => void props.storage.save()}
        >
          {t("save")}
        </Button>
      </Show>
      <Show when={props.mayPublish}>
        <Button size="sm" variant="primary" onClick={() => props.onAsk("publish")}>
          {t("publish")}
        </Button>
      </Show>
    </div>
  )
}

function SheetTools() {
  const editor = useSimple()
  const { t, say } = useSpeech()

  return (
    <div class={styles.tools}>
      <div class={styles.sample}>
        <ChoiceField
          label={t("sample")}
          value={editor.pages.sample()}
          options={editor.contract.samples.map(({ name, label }) => ({
            value: name,
            label: say(label),
          }))}
          onChange={editor.pages.setSample}
        />
      </div>
      <Show when={editor.mayDesign}>
        <Button disabled={!editor.canUndo()} onClick={() => editor.undo()}>
          {t("undo")}
        </Button>
        <Button disabled={!editor.canRedo()} onClick={() => editor.redo()}>
          {t("redo")}
        </Button>
        <CheckField
          label={t("asPrinted")}
          checked={editor.asPrinted()}
          onChange={editor.setAsPrinted}
        />
      </Show>
    </div>
  )
}

/** Whether every sample prints whole, or why not, in words that say what to do about it. */
function Verdict() {
  const editor = useSimple()
  const { t, say } = useSpeech()

  const text = (problem: Problem) =>
    problem.kind === "too_narrow"
      ? `${t("needsRoom")} ${problem.detail} mm.`
      : `${say(problemWords[problem.kind])}: ${problem.detail}`

  return (
    <Show
      when={editor.problems().length > 0}
      fallback={
        <p role="status" class={formDesigner.note}>
          {editor.pages.checked() ? t("noProblems") : t("checking")}
        </p>
      }
    >
      <ul role="alert" class={formDesigner.list}>
        <For each={editor.problems()}>{(problem) => <li>{text(problem)}</li>}</For>
      </ul>
    </Show>
  )
}

/** Ctrl+S, Ctrl+Z, and Ctrl+Y. A field a person types in keeps its own undo. */
const listenToKeys = (editor: ReturnType<typeof createSimpleEditor>, storage: Storage) => {
  const save = () => {
    if (storage.maySave()) void storage.save()
  }

  const always = new Map([["s", save]])

  const onPage = new Map([
    ["z", editor.undo],
    ["y", editor.redo],
  ])

  const actionOf = ({ key, target }: KeyboardEvent) => {
    const name = key.toLowerCase()
    const isTyping = target instanceof Element && target.matches("input, textarea")

    return always.get(name) ?? (isTyping ? undefined : onPage.get(name))
  }

  onSettled(() => {
    const press = (event: KeyboardEvent) => {
      const act = event.ctrlKey || event.metaKey ? actionOf(event) : undefined

      if (act === undefined) return
      event.preventDefault()
      act()
    }

    globalThis.addEventListener("keydown", press)

    return () => globalThis.removeEventListener("keydown", press)
  })
}

export function SimpleScreen(props: SimpleScreenProps) {
  const scope = useContext(ApiRuntime)
  const { t } = useSpeech()
  const { form, onLeave, onOpen } = props

  const editor = createSimpleEditor({
    ...form,
    loadImage: (name) => runRequest(scope, getTemplateImage(form.fields.contract.type, name)),
  })

  const storage = createStorage({
    documentType: form.fields.contract.type,
    stored: form.stored,
    start: form.start,
    draft: editor.form,
  })

  const [question, setQuestion] = createSignal<Question | null>(null)

  const asked = (one: Question): AskedProps => ({
    open: question() === one,
    onOpenChange: (open) => setQuestion(open ? one : null),
  })

  const ask = (next: Question) =>
    next === "leave" && !storage.dirty() ? onLeave() : setQuestion(next)

  guardChanges(storage.dirty)
  listenToKeys(editor, storage)

  return (
    <SimpleContext value={editor}>
      <div class={styles.page}>
        <header>
          <h1>
            <VisuallyHidden>{storage.name()}</VisuallyHidden>
          </h1>
          <SimpleBar storage={storage} mayPublish={form.mayPublish} onAsk={ask} />
          <LevelPath mayDesign={form.mayDesign} onDevelop={() => ask("develop")} />
        </header>
        <Show when={storage.message()}>
          {(message) => (
            <p role={message() === "publishDone" ? "status" : "alert"} class={formDesigner.notice}>
              {t(message())}
            </p>
          )}
        </Show>
        <div class={styles.body}>
          <div class={layout.stack}>
            <SheetTools />
            <Verdict />
            <SimpleSheet />
          </div>
          <SimpleSettings />
        </div>
      </div>
      <PublishDialog
        {...asked("publish")}
        storage={storage}
        blocked={editor.problems().length > 0}
        checked={editor.pages.checked()}
      />
      <LeaveDialog {...asked("leave")} onLeave={onLeave} />
      <SourceDialog
        {...asked("source")}
        draft={editor.form()}
        mayDesign={form.mayDesign}
        onApply={(draft) => {
          if (isSimple(draft)) editor.change(() => draft)
        }}
      />
      <DevelopDialog asked={asked("develop")} storage={storage} onMade={onOpen} />
    </SimpleContext>
  )
}
