import { createEffect, createSignal, useContext } from "solid-js"
import type { FormDraft } from "../../../../../framework/foundation/document-template/mod.ts"
import { RequestFailure } from "../../shared/api.ts"
import { ApiRuntime, runRequest } from "../../shared/runtime.ts"
import { developTemplate, publishTemplate, saveTemplate, type StoredTemplate } from "./service.ts"
import type { WordName } from "./words.ts"

const failures = new Map<string, WordName>([
  ["DocumentTemplateRevisionConflict", "conflict"],
  ["DocumentTemplateNameTaken", "nameTaken"],
  ["DocumentTemplateInvalid", "invalid"],
  ["DocumentTemplateLevelFixed", "levelFixed"],
  ["forbidden", "forbidden"],
])

const failureWord = (error: Error): WordName => {
  if (!(error instanceof RequestFailure)) return "notSaved"

  return failures.get(error.code ?? error.kind) ?? "notSaved"
}

/** Saving and publishing: the server keeps a draft with a revision, and versions that never change. */
export const createStorage = <Draft extends FormDraft>(input: {
  readonly documentType: string
  readonly stored: StoredTemplate
  readonly start: Draft
  readonly draft: () => Draft
}) => {
  const { documentType, stored } = input
  const scope = useContext(ApiRuntime)
  const [kept, setKept] = createSignal(stored)
  const [name, setName] = createSignal(stored.name)
  const [busy, setBusy] = createSignal(false)
  const [message, setMessage] = createSignal<WordName | null>(null)
  const [published, setPublished] = createSignal(stored.published)
  // The draft came as another object, so the first change is one the person made.
  const [savedDraft, setSavedDraft] = createSignal<FormDraft>(input.start)
  const dirty = () => input.draft() !== savedDraft() || name() !== kept().name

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
    const draft = input.draft()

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
    setSavedDraft(() => draft)

    return next.revision
  }

  /** Saves what is not saved yet, and says which revision then stands. */
  const settle = async () => (dirty() ? await write() : kept().revision)

  return {
    name,
    setName,
    kept,
    busy,
    message,
    published,
    dirty,
    maySave: () => dirty() && !busy() && name().trim() !== "",
    documentType,
    save: () =>
      attempt(async () => {
        await write()
      }),
    publish: () =>
      attempt(async () => {
        const expectedRevision = await settle()

        const version = await runRequest(
          scope,
          publishTemplate({ documentType, id: kept().id, expectedRevision }),
        )

        setPublished(version)
        setMessage("publishDone")
      }),
    /** Makes an advanced form from this simple one, as it stands on screen. */
    develop: (newName: string, onMade: (id: string) => void) =>
      attempt(async () => {
        const expectedRevision = await settle()

        const made = await runRequest(
          scope,
          developTemplate({ documentType, id: kept().id, expectedRevision, name: newName }),
        )

        onMade(made.id)
      }),
  }
}

export type Storage = ReturnType<typeof createStorage>

/** Asks before a form with changes is lost with the page. */
export const guardChanges = (dirty: () => boolean) =>
  createEffect(dirty, (now) => {
    if (!now) return undefined
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    globalThis.addEventListener("beforeunload", warn)

    return () => globalThis.removeEventListener("beforeunload", warn)
  })
