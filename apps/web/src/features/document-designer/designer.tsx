import { createSignal, For, onSettled, Show, useContext } from "solid-js"
import * as Schema from "effect/Schema"
import {
  FormTemplate,
  isSimple,
} from "../../../../../framework/foundation/document-template/mod.ts"
import { getTemplateImage } from "../../shared/document-engine/printed-form.ts"
import { ApiRuntime, runRequest } from "../../shared/runtime.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { Dialog, DialogCloseButton } from "../../ui/primitives/dialog.tsx"
import { Input } from "../../ui/primitives/input.tsx"
import { VisuallyHidden } from "../../ui/primitives/visually-hidden.tsx"
import "../../ui/workbench.ts"
import { type Commands, createCommands, pressed } from "./commands.ts"
import { TextField } from "./controls.tsx"
import { Desk } from "./desk.tsx"
import { type AskedProps, LeaveDialog, PublishDialog, StorageStatus } from "./dialogs.tsx"
import { useSpeech } from "./language.ts"
import { LibraryDock } from "./library-dock.tsx"
import { Menus } from "./menus.tsx"
import { PropertiesDock } from "./properties.tsx"
import { ReportsDock } from "./reports-dock.tsx"
import { createDesigner, DesignerContext, type DesignerInput, useDesigner } from "./state.ts"
import { SourceDialog } from "./source-dialog.tsx"
import { StatusBar } from "./status-bar.tsx"
import { createStorage, guardChanges, type Storage } from "./storage.ts"
import { StructureDock } from "./structure-dock.tsx"
import { ToolRows } from "./toolbars.tsx"
import { UseFormDialog } from "./use-form.tsx"
import { type Pane, panes } from "./view.ts"

export interface OpenForm extends Omit<DesignerInput, "loadImage"> {
  readonly mayPublish: boolean
}

const download = (name: string, content: string) => {
  const url = URL.createObjectURL(new Blob([content], { type: "application/json" }))
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  URL.revokeObjectURL(url)
}

/** A form as a file: written to the person's own machine, or read from it. */
function FilePicker(props: { readonly onReady: (choose: () => void) => void }) {
  const designer = useDesigner()
  const { t } = useSpeech()
  const [refused, setRefused] = createSignal(false)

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
      <input
        ref={(element) => {
          props.onReady(() => element.click())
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
      <Show when={refused()}>
        <p role="alert" class={styles.notice}>
          {t("importFailed")}
        </p>
      </Show>
    </>
  )
}

/** The questions a command asks before it goes on. One is open at a time. */
type Question = "publish" | "leave" | "block" | "source"

function BlockDialog(props: AskedProps) {
  const designer = useDesigner()
  const { t } = useSpeech()
  const [name, setName] = createSignal("")

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (open) setName("")
        props.onOpenChange(open)
      }}
      title={t("makeBlock")}
      description={t("blocksNote")}
      footer={
        <>
          <DialogCloseButton label={t("cancel")} />
          <Show when={name().trim() !== ""}>
            <DialogCloseButton
              label={t("makeBlock")}
              variant="primary"
              onClick={() => designer.makeBlock(name().trim())}
            />
          </Show>
        </>
      }
    >
      <TextField label={t("blockName")} maxLength={60} value={name()} onChange={setName} />
    </Dialog>
  )
}

/** The simple form this one took its skeleton from. It does not lead back there. */
function Origin() {
  const { origin } = useDesigner()
  const { t } = useSpeech()

  return (
    <p class={styles.barStatus}>
      <strong>{t("advanced")}</strong>
      {origin === null
        ? null
        : ` · ${t("skeleton")} ${origin.name}, ${t("revision").toLowerCase()} ${origin.revision}`}
    </p>
  )
}

function TopBar(props: {
  readonly storage: Storage
  readonly commands: Commands
  readonly mayPublish: boolean
}) {
  const designer = useDesigner()
  const { t, language } = useSpeech()

  return (
    <div class={styles.topBar}>
      <div class={styles.barName}>
        <Input
          compact
          aria-label={t("formName")}
          maxlength={80}
          disabled={!designer.mayDesign}
          value={props.storage.name()}
          onInput={(event) => props.storage.setName(event.currentTarget.value)}
        />
      </div>
      <Menus commands={props.commands} />
      <span class={styles.barSpace} />
      <Origin />
      <StorageStatus storage={props.storage} mayDesign={designer.mayDesign} />
      <Button
        variant="ghost"
        size="compact"
        lang={language() === "id" ? "en" : "id"}
        onClick={() => props.commands.view.language().run()}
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
          size="compact"
          loading={props.storage.busy()}
          disabled={!props.storage.maySave()}
          onClick={() => void props.storage.save()}
        >
          {t("save")}
        </Button>
      </Show>
      <Show when={props.mayPublish}>
        <Button
          size="compact"
          variant="primary"
          onClick={() => props.commands.file.publish().run()}
        >
          {t("publish")}
        </Button>
      </Show>
    </div>
  )
}

const paneWords = { pages: "pages", library: "library", properties: "properties" } as const

/** On a narrow screen: the pages, or one of the two columns beside them. */
function PaneSwitch() {
  const { view } = useDesigner()
  const { t } = useSpeech()

  return (
    <div class={styles.panes} role="group" aria-label={t("panes")}>
      <For each={panes}>
        {(pane) => (
          <button
            type="button"
            class={styles.pane}
            aria-pressed={view.pane() === pane ? "true" : "false"}
            onClick={() => view.setPane(pane)}
          >
            {t(paneWords[pane])}
          </button>
        )}
      </For>
    </div>
  )
}

/** The columns of the workbench. A wide screen shows them all, a narrow one the pane it is on. */
function Workbench(props: { readonly name: string }) {
  const { view } = useDesigner()
  const { t } = useSpeech()
  const shown = (pane: Pane) => (view.pane() === pane ? styles.shown : styles.away)

  return (
    <div class={styles.body}>
      <aside class={[styles.dock, styles.dockStart, shown("library")]} aria-label={t("library")}>
        <LibraryDock />
        <StructureDock />
      </aside>
      <div class={[styles.dock, styles.dockCenter, shown("pages")]}>
        <div class={styles.deskPanel}>
          <Desk name={props.name} />
        </div>
        <div class={styles.reports}>
          <ReportsDock />
        </div>
      </div>
      <aside
        class={[styles.dock, styles.dockEnd, shown("properties")]}
        aria-labelledby="designer-properties"
      >
        <PropertiesDock />
      </aside>
    </div>
  )
}

export function DesignerScreen(props: { readonly form: OpenForm; readonly onLeave: () => void }) {
  const scope = useContext(ApiRuntime)
  const speech = useSpeech()
  const { form, onLeave } = props

  const designer = createDesigner({
    ...form,
    loadImage: (name) => runRequest(scope, getTemplateImage(form.fields.contract.type, name)),
  })

  const storage = createStorage({
    documentType: form.fields.contract.type,
    stored: form.stored,
    start: form.template,
    draft: designer.template,
  })

  const [question, setQuestion] = createSignal<Question | null>(null)
  let chooseFile = () => {}

  const commands = createCommands(designer, speech, {
    mayPublish: form.mayPublish,
    maySave: () => designer.mayDesign && storage.maySave(),
    save: () => void storage.save(),
    publish: () => setQuestion("publish"),
    importFile: () => chooseFile(),
    exportFile: () =>
      download(`${storage.name()}.json`, JSON.stringify(designer.template(), undefined, 2)),
    source: () => setQuestion("source"),
    leave: () => (storage.dirty() ? setQuestion("leave") : onLeave()),
    nameBlock: () => setQuestion("block"),
  })

  const asked = (one: Question) => ({
    open: question() === one,
    onOpenChange: (open: boolean) => setQuestion(open ? one : null),
  })

  guardChanges(storage.dirty)

  // The workbench has a look of its own (ADR-0236), also for its menus and dialogs.
  onSettled(() => {
    document.documentElement.dataset["look"] = "workbench"

    return () => {
      delete document.documentElement.dataset["look"]
    }
  })

  onSettled(() => {
    const press = (event: KeyboardEvent) => {
      if (pressed(event, commands, designer)) event.preventDefault()
    }

    globalThis.addEventListener("keydown", press)

    return () => globalThis.removeEventListener("keydown", press)
  })

  return (
    <DesignerContext value={designer}>
      <header>
        <h1>
          <VisuallyHidden>{storage.name()}</VisuallyHidden>
        </h1>
        <TopBar storage={storage} commands={commands} mayPublish={form.mayPublish} />
        <ToolRows commands={commands} />
      </header>
      <Show when={storage.message()}>
        {(message) => (
          <p role={message() === "publishDone" ? "status" : "alert"} class={styles.notice}>
            {speech.t(message())}
          </p>
        )}
      </Show>
      <FilePicker
        onReady={(choose) => {
          chooseFile = choose
        }}
      />
      <PaneSwitch />
      <Workbench name={storage.name()} />
      <StatusBar />
      <PublishDialog
        {...asked("publish")}
        storage={storage}
        blocked={designer.problems().length > 0}
        checked={designer.pages.checked()}
      />
      <LeaveDialog {...asked("leave")} onLeave={onLeave} />
      <BlockDialog {...asked("block")} />
      <SourceDialog
        {...asked("source")}
        draft={designer.template()}
        mayDesign={designer.mayDesign}
        onApply={(draft) => {
          if (!isSimple(draft)) designer.change(() => draft)
        }}
      />
    </DesignerContext>
  )
}
