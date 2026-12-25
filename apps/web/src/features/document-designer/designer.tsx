import { createEffect, createSignal, onSettled, Show, useContext } from "solid-js"
import * as Schema from "effect/Schema"
import { FormTemplate } from "../../../../../framework/foundation/document-template/mod.ts"
import { RequestFailure } from "../../shared/api.ts"
import { PrintRefused } from "../../shared/document-engine/client.ts"
import { getTemplateImage } from "../../shared/document-engine/printed-form.ts"
import { PdfView } from "../../shared/document-engine/pdf-view.tsx"
import { ApiRuntime, runRequest } from "../../shared/runtime.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { Dialog, DialogCloseButton } from "../../ui/primitives/dialog.tsx"
import { Input } from "../../ui/primitives/input.tsx"
import { VisuallyHidden } from "../../ui/primitives/visually-hidden.tsx"
import { Select } from "../../ui/primitives/select.tsx"
import { Canvas } from "./canvas.tsx"
import { useSpeech } from "./language.ts"
import { LibraryPanel } from "./panels.tsx"
import { PropertiesPanel } from "./properties.tsx"
import { ProblemsPanel } from "./problems.tsx"
import { publishTemplate, saveTemplate, type StoredTemplate } from "./service.ts"
import {
  createDesigner,
  DesignerContext,
  type Designer,
  type DesignerInput,
  useDesigner,
} from "./state.ts"
import { UseFormDialog } from "./use-form.tsx"
import type { WordName } from "./words.ts"

export interface OpenForm extends Omit<DesignerInput, "loadImage"> {
  readonly mayPublish: boolean
}

const failures = new Map<string, WordName>([
  ["DocumentTemplateRevisionConflict", "conflict"],
  ["DocumentTemplateNameTaken", "nameTaken"],
  ["DocumentTemplateInvalid", "invalid"],
  ["forbidden", "forbidden"],
])

const failureWord = (error: Error): WordName => {
  if (!(error instanceof RequestFailure)) return "notSaved"

  return failures.get(error.code ?? error.kind) ?? "notSaved"
}

/** Saving and publishing: the server keeps a draft with a revision, and versions that never change. */
const createStorage = (designer: Designer, stored: StoredTemplate) => {
  const scope = useContext(ApiRuntime)
  const [kept, setKept] = createSignal(stored)
  const [name, setName] = createSignal(stored.name)
  const [busy, setBusy] = createSignal(false)
  const [message, setMessage] = createSignal<WordName | null>(null)
  const [published, setPublished] = createSignal(stored.published)
  const documentType = designer.contract.type
  // The draft came as another object, so the first change is one the person made.
  const [savedDraft, setSavedDraft] = createSignal(stored.draft)
  const dirty = () => designer.template() !== savedDraft() || name() !== kept().name

  const attempt = async (work: () => Promise<void>) => {
    if (busy()) return
    setBusy(true)
    setMessage(null)

    try {
      await work()
    } catch (error) {
      setMessage(error instanceof Error ? failureWord(error) : "notSaved")
    } finally {
      setBusy(false)
    }
  }

  const write = async () => {
    const draft = designer.template()

    const next = await runRequest(
      scope,
      saveTemplate({
        documentType,
        id: kept().id,
        expectedRevision: kept().revision,
        name: name().trim(),
        draft,
      }),
    )

    setKept(next)
    setSavedDraft(draft)

    return next.revision
  }

  return {
    name,
    setName,
    kept,
    busy,
    message,
    published,
    dirty,
    documentType,
    save: () =>
      attempt(async () => {
        await write()
      }),
    publish: () =>
      attempt(async () => {
        const expectedRevision = dirty() ? await write() : kept().revision

        const version = await runRequest(
          scope,
          publishTemplate({ documentType, id: kept().id, expectedRevision }),
        )

        setPublished(version)
        setMessage("publishDone")
      }),
  }
}

type Storage = ReturnType<typeof createStorage>

const zooms = ["fit", "0.5", "0.75", "1", "1.25", "1.5", "2", "3"] as const

const download = (name: string, content: string) => {
  const url = URL.createObjectURL(new Blob([content], { type: "application/json" }))
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  URL.revokeObjectURL(url)
}

function FileActions(props: { readonly storage: Storage }) {
  const designer = useDesigner()
  const { t } = useSpeech()
  const [refused, setRefused] = createSignal(false)
  let picker: HTMLInputElement | undefined

  const importFile = async (file: File | undefined) => {
    if (file === undefined) return

    try {
      const template = Schema.decodeUnknownSync(Schema.fromJsonString(FormTemplate))(
        await file.text(),
      )

      const fits = template.contract.type === designer.contract.type
      setRefused(!fits)

      if (fits) designer.change(() => template)
    } catch {
      setRefused(true)
    }
  }

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        onClick={() =>
          download(
            `${props.storage.name()}.json`,
            JSON.stringify(designer.template(), undefined, 2),
          )
        }
      >
        {t("exportFile")}
      </Button>
      <Show when={designer.mayDesign}>
        <Button variant="ghost" size="sm" onClick={() => picker?.click()}>
          {t("importFile")}
        </Button>
        <input
          ref={(element) => {
            picker = element
          }}
          type="file"
          hidden
          accept="application/json,.json"
          aria-label={t("importFile")}
          onChange={(event) => {
            void importFile(event.currentTarget.files?.[0])
            event.currentTarget.value = ""
          }}
        />
      </Show>
      <Show when={refused()}>
        <p role="alert">{t("importFailed")}</p>
      </Show>
    </>
  )
}

/** The sample as the PDF that would print, or the reason it would not. */
function PdfDialog(props: { readonly name: string }) {
  const designer = useDesigner()
  const { t } = useSpeech()
  const [pdf, setPdf] = createSignal<Uint8Array<ArrayBuffer> | null>(null)
  const [failure, setFailure] = createSignal<WordName | null>(null)
  const [open, setOpen] = createSignal(false)

  const show = async () => {
    setPdf(null)
    setFailure(null)
    setOpen(true)

    try {
      setPdf(await designer.engine.pdf(designer.pages.job()))
    } catch (error) {
      setFailure(error instanceof PrintRefused ? "publishBlocked" : "engineFailed")
    }
  }

  return (
    <>
      <Button size="sm" onClick={() => void show()}>
        {t("previewPdf")}
      </Button>
      <Dialog wide title={props.name} open={open()} onOpenChange={setOpen}>
        <Show when={failure()}>{(word) => <p role="alert">{t(word())}</p>}</Show>
        <Show
          when={pdf()}
          fallback={
            <Show when={failure() === null}>
              <p role="status">{t("loading")}</p>
            </Show>
          }
        >
          {(bytes) => (
            <PdfView
              pdf={bytes()}
              title={props.name}
              download={t("download")}
              noViewer={t("noViewer")}
              fileName={`${props.name}.pdf`}
            />
          )}
        </Show>
      </Dialog>
    </>
  )
}

function PublishDialog(props: { readonly storage: Storage }) {
  const designer = useDesigner()
  const { t } = useSpeech()

  const reason = () => {
    if (designer.problems().length > 0) return t("publishBlocked")

    return designer.pages.checked() ? undefined : t("publishChecking")
  }

  return (
    <Dialog
      trigger={<span>{t("publish")}</span>}
      triggerVariant="primary"
      title={t("publishAsk")}
      description={reason() ?? t("publishNote")}
      footer={
        <>
          <DialogCloseButton label={t("cancel")} />
          <Show when={reason() === undefined}>
            <DialogCloseButton
              label={t("publish")}
              variant="primary"
              onClick={() => void props.storage.publish()}
            />
          </Show>
        </>
      }
    />
  )
}

function StorageStatus(props: { readonly storage: Storage }) {
  const { t } = useSpeech()
  const designer = useDesigner()

  const status = () => {
    if (!designer.mayDesign) return t("viewOnly")

    if (props.storage.busy()) return t("saving")

    return props.storage.dirty() ? t("unsaved") : t("saved")
  }

  return (
    <p class={styles.barStatus} role="status">
      {t("revision")} {props.storage.kept().revision} · {status()} ·{" "}
      {props.storage.published() === null
        ? t("notPublished")
        : `${t("version")} ${props.storage.published()?.version}`}
    </p>
  )
}

function ViewControls(props: { readonly zoom: string; readonly onZoom: (zoom: string) => void }) {
  const designer = useDesigner()
  const { t, say } = useSpeech()

  return (
    <>
      <div class={styles.view}>
        <Select
          aria-label={t("sample")}
          value={designer.pages.sample()}
          options={designer.contract.samples.map(({ name, label }) => ({
            value: name,
            label: say(label),
          }))}
          onChange={(event) => designer.pages.setSample(event.currentTarget.value)}
        />
      </div>
      <div class={styles.view}>
        <Select
          aria-label={t("zoom")}
          value={props.zoom}
          options={zooms.map((value) => ({
            value,
            label: value === "fit" ? t("fitWidth") : `${Number(value) * 100}%`,
          }))}
          onChange={(event) => props.onZoom(event.currentTarget.value)}
        />
      </div>
    </>
  )
}

function Toolbar(props: {
  readonly storage: Storage
  readonly mayPublish: boolean
  readonly zoom: string
  readonly onZoom: (zoom: string) => void
  readonly onLeave: () => void
}) {
  const designer = useDesigner()
  const { t, language, change } = useSpeech()

  return (
    <header>
      <h1>
        <VisuallyHidden>{props.storage.name()}</VisuallyHidden>
      </h1>
      <div class={styles.bar}>
        <LeaveButton dirty={props.storage.dirty()} onLeave={props.onLeave} />
        <div class={styles.barName}>
          <Input
            aria-label={t("formName")}
            maxlength={80}
            disabled={!designer.mayDesign}
            value={props.storage.name()}
            onInput={(event) => props.storage.setName(event.currentTarget.value)}
          />
        </div>
        <StorageStatus storage={props.storage} />
        <span class={styles.barSpace} />
        <Button
          variant="ghost"
          size="sm"
          lang={language() === "id" ? "en" : "id"}
          onClick={() => change(language() === "id" ? "en" : "id")}
        >
          {t("otherLanguage")}
        </Button>
        <Show when={props.storage.published()}>
          {(version) => (
            <UseFormDialog documentType={props.storage.documentType} versionId={version().id} />
          )}
        </Show>
        <Show when={designer.mayDesign}>
          <Button
            loading={props.storage.busy()}
            disabled={!props.storage.dirty() || props.storage.name().trim() === ""}
            onClick={() => void props.storage.save()}
          >
            {t("save")}
          </Button>
        </Show>
        <Show when={props.mayPublish}>
          <PublishDialog storage={props.storage} />
        </Show>
      </div>
      <div class={styles.bar}>
        <Show when={designer.mayDesign}>
          <Button size="sm" disabled={!designer.canUndo()} onClick={() => designer.undo()}>
            {t("undo")}
          </Button>
          <Button size="sm" disabled={!designer.canRedo()} onClick={() => designer.redo()}>
            {t("redo")}
          </Button>
        </Show>
        <div class={styles.actions}>
          <ViewControls zoom={props.zoom} onZoom={props.onZoom} />
        </div>
        <span class={styles.barSpace} />
        <PdfDialog name={props.storage.name()} />
        <FileActions storage={props.storage} />
      </div>
    </header>
  )
}

function LeaveButton(props: { readonly dirty: boolean; readonly onLeave: () => void }) {
  const { t } = useSpeech()

  return (
    <Show
      when={props.dirty}
      fallback={
        <Button variant="ghost" size="sm" onClick={() => props.onLeave()}>
          {t("backToList")}
        </Button>
      }
    >
      <Dialog
        trigger={<span>{t("backToList")}</span>}
        triggerVariant="ghost"
        title={t("leaveAsk")}
        description={t("leaveNote")}
        footer={
          <>
            <DialogCloseButton label={t("cancel")} />
            <DialogCloseButton label={t("leave")} variant="danger" onClick={props.onLeave} />
          </>
        }
      />
    </Show>
  )
}

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && target.closest("input, textarea, select") !== null

type Shortcut = (designer: Designer, storage: Storage, event: KeyboardEvent) => void

/** With Ctrl or Cmd. These work while typing too, because an input holds no value of its own. */
const everywhere = new Map<string, Shortcut>([
  ["s", (_, storage) => void storage.save()],
  ["z", (designer, _, event) => (event.shiftKey ? designer.redo() : designer.undo())],
  ["y", (designer) => designer.redo()],
])

const onParts = new Map<string, Shortcut>([
  ["d", (designer) => designer.duplicate(designer.selection())],
  ["g", (designer) => designer.group()],
])

const plain = new Map<string, Shortcut>([
  ["Delete", (designer) => designer.remove(designer.selection())],
  ["Backspace", (designer) => designer.remove(designer.selection())],
  [
    "Escape",
    (designer) => {
      const parent = designer.selected()?.parent ?? null
      designer.select(parent === null ? [] : [parent])
    },
  ],
])

const commandFor = (key: string, typing: boolean) =>
  everywhere.get(key) ?? (typing ? undefined : onParts.get(key))

const shortcutFor = (event: KeyboardEvent) => {
  const typing = isTyping(event.target)

  if (event.ctrlKey || event.metaKey) return commandFor(event.key.toLowerCase(), typing)

  return typing ? undefined : plain.get(event.key)
}

export function DesignerScreen(props: { readonly form: OpenForm; readonly onLeave: () => void }) {
  const scope = useContext(ApiRuntime)
  const { t } = useSpeech()
  const { form, onLeave } = props

  const designer = createDesigner({
    ...form,
    loadImage: (name) => runRequest(scope, getTemplateImage(form.fields.contract.type, name)),
  })

  const storage = createStorage(designer, form.stored)
  const [zoom, setZoom] = createSignal("fit")

  createEffect(
    () => storage.dirty(),
    (dirty) => {
      if (!dirty) return undefined
      const warn = (event: BeforeUnloadEvent) => event.preventDefault()
      globalThis.addEventListener("beforeunload", warn)

      return () => globalThis.removeEventListener("beforeunload", warn)
    },
  )

  onSettled(() => {
    const press = (event: KeyboardEvent) => {
      const shortcut = shortcutFor(event)

      // A dialog over the designer has the keys to itself.
      if (shortcut === undefined || document.querySelector('[role="dialog"]') !== null) return
      event.preventDefault()
      shortcut(designer, storage, event)
    }

    globalThis.addEventListener("keydown", press)

    return () => globalThis.removeEventListener("keydown", press)
  })

  return (
    <DesignerContext value={designer}>
      <Toolbar
        storage={storage}
        mayPublish={form.mayPublish}
        zoom={zoom()}
        onZoom={setZoom}
        onLeave={onLeave}
      />
      <Show when={storage.message()}>
        {(message) => (
          <p role={message() === "publishDone" ? "status" : "alert"} class={styles.notice}>
            {t(message())}
          </p>
        )}
      </Show>
      <div class={styles.body}>
        <LibraryPanel />
        <div class={styles.desk}>
          <Canvas zoom={zoom() === "fit" ? "fit" : Number(zoom())} />
          <ProblemsPanel />
        </div>
        <PropertiesPanel />
      </div>
    </DesignerContext>
  )
}
