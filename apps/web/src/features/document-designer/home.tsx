import { useQueryClient } from "@tanstack/solid-query"
import type { JSX } from "@solidjs/web"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { createSignal, Errored, For, Loading, Show, useContext } from "solid-js"
import { FormTemplate } from "../../../../../framework/foundation/document-template/mod.ts"
import { RequestFailure } from "../../shared/api.ts"
import { ApiRuntime, runRequest } from "../../shared/runtime.ts"
import { serverQueryKey } from "../../shared/server-query.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { layout } from "../../ui/foundations/layout.ts"
import { typography } from "../../ui/foundations/typography.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { Dialog, DialogCloseButton } from "../../ui/primitives/dialog.tsx"
import { FormField } from "../../ui/primitives/form-field.tsx"
import { VisuallyHidden } from "../../ui/primitives/visually-hidden.tsx"
import { ChoiceField, TextField } from "./controls.tsx"
import { useSpeech } from "./language.ts"
import { createDocumentsQuery, createFieldsQuery, createTemplatesQuery } from "./queries.ts"
import {
  archiveTemplate,
  createTemplate,
  type StoredTemplate,
  type TemplateDocument,
  type TemplateFields,
  type TemplateSummary,
} from "./service.ts"
import type { WordName } from "./words.ts"

/** The forms of each document type: open one, start one, or take one off the list. */

/** Shows what is loading or failed in the language of the designer. */
export function Waiting(props: { readonly children: JSX.Element }) {
  const { t } = useSpeech()

  return (
    <Errored
      fallback={(_, reset) => (
        <div class={layout.stack}>
          <p role="alert">{t("notLoaded")}</p>
          <div>
            <Button onClick={() => reset()}>{t("retry")}</Button>
          </div>
        </div>
      )}
    >
      <Loading
        fallback={
          <p role="status" aria-busy="true">
            {t("loading")}
          </p>
        }
      >
        {props.children}
      </Loading>
    </Errored>
  )
}

const dateText = (moment: string, language: string) =>
  new Intl.DateTimeFormat(language === "id" ? "id-ID" : "en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(moment))

interface FormsProps {
  readonly document: TemplateDocument
  readonly onOpen: (documentType: string, id: string) => void
}

const useForget = (documentType: () => string) => {
  const scope = useContext(ApiRuntime)
  const client = useQueryClient()

  return () =>
    client.invalidateQueries({
      queryKey: serverQueryKey(scope.tenantId, ["document-templates", documentType(), "templates"]),
    })
}

function FormRow(props: FormsProps & { readonly form: TemplateSummary }) {
  const scope = useContext(ApiRuntime)
  const { t, language } = useSpeech()
  const forget = useForget(() => props.document.documentType)
  const [failed, setFailed] = createSignal(false)

  const archive = async () => {
    try {
      await runRequest(scope, archiveTemplate(props.document.documentType, props.form.id))
      await forget()
    } catch {
      setFailed(true)
    }
  }

  return (
    <tr>
      <th scope="row">{props.form.name}</th>
      <td>
        {props.form.published === null
          ? t("notPublished")
          : `${t("version")} ${props.form.published.version}`}
      </td>
      <td class={[layout.datum, styles.spare]}>{dateText(props.form.updatedAt, language())}</td>
      <td>
        <div class={layout.actionRow}>
          <Button
            size="sm"
            aria-label={`${t("open")} ${props.form.name}`}
            onClick={() => props.onOpen(props.document.documentType, props.form.id)}
          >
            {t("open")}
          </Button>
          <Show when={props.document.mayDesign}>
            <Dialog
              trigger={<span>{t("archive")}</span>}
              triggerVariant="ghost"
              title={t("archiveAsk")}
              description={t("archiveNote")}
              footer={
                <>
                  <DialogCloseButton label={t("cancel")} />
                  <DialogCloseButton
                    label={t("archive")}
                    variant="danger"
                    onClick={() => void archive()}
                  />
                </>
              }
            />
          </Show>
          <Show when={failed()}>
            <p role="alert">{t("notSaved")}</p>
          </Show>
        </div>
      </td>
    </tr>
  )
}

const readForm = (file: File, documentType: string) =>
  Effect.tryPromise(() => file.text()).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(FormTemplate))),
    Effect.filterOrFail(
      (template) => template.contract.type === documentType,
      () => "another document type",
    ),
  )

const createFailure = (error: Error | undefined): WordName =>
  error instanceof RequestFailure && error.code === "DocumentTemplateNameTaken"
    ? "nameTaken"
    : "notSaved"

function NewForm(props: {
  readonly documentType: string
  readonly fields: TemplateFields
  readonly onCreated: (form: StoredTemplate) => void
}) {
  const scope = useContext(ApiRuntime)
  const { t, say } = useSpeech()
  const [name, setName] = createSignal("")
  const [starter, setStarter] = createSignal("0")
  const [file, setFile] = createSignal<File | undefined>(undefined)
  const [message, setMessage] = createSignal<WordName | null>(null)
  const [busy, setBusy] = createSignal(false)

  const draft = async () => {
    const chosen = file()

    return chosen === undefined
      ? props.fields.starters[Number(starter())]?.template
      : Effect.runPromise(readForm(chosen, props.documentType)).catch(() => undefined)
  }

  const create = async () => {
    setBusy(true)
    setMessage(null)

    try {
      const template = await draft()

      if (template === undefined) setMessage("importFailed")
      else {
        props.onCreated(
          await runRequest(
            scope,
            createTemplate({
              documentType: props.documentType,
              name: name().trim(),
              draft: template,
            }),
          ),
        )
      }
    } catch (error) {
      setMessage(createFailure(error instanceof Error ? error : undefined))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog trigger={<span>{t("newForm")}</span>} triggerVariant="primary" title={t("newForm")}>
      <TextField label={t("formName")} maxLength={80} value={name()} onChange={setName} />
      <ChoiceField
        label={t("startFrom")}
        value={starter()}
        options={props.fields.starters.map((one, index) => ({
          value: String(index),
          label: say(one.name),
        }))}
        onChange={setStarter}
      />
      <FormField label={t("importFile")}>
        {(control) => (
          <input
            {...control}
            type="file"
            accept="application/json,.json"
            onChange={(event) => setFile(event.currentTarget.files?.[0])}
          />
        )}
      </FormField>
      <Show when={message()}>{(word) => <p role="alert">{t(word())}</p>}</Show>
      <div>
        <Button
          variant="primary"
          loading={busy()}
          disabled={name().trim() === ""}
          onClick={() => void create()}
        >
          {t("create")}
        </Button>
      </div>
    </Dialog>
  )
}

function CreateForm(props: FormsProps) {
  const scope = useContext(ApiRuntime)
  const forget = useForget(() => props.document.documentType)
  const documentType = props.document.documentType
  const fields = createFieldsQuery(scope, documentType)

  return (
    <Show when={fields.data}>
      {(data) => (
        <NewForm
          documentType={documentType}
          fields={data()}
          onCreated={(form) => {
            void forget()
            props.onOpen(documentType, form.id)
          }}
        />
      )}
    </Show>
  )
}

function DocumentForms(props: FormsProps) {
  const scope = useContext(ApiRuntime)
  const { t, say } = useSpeech()
  const forms = createTemplatesQuery(scope, props.document.documentType)
  const heading = `forms-${props.document.documentType}`

  return (
    <section class={layout.stack} aria-labelledby={heading}>
      <div class={layout.workspaceHeading}>
        <h2 id={heading} class={typography.sectionTitle}>
          {say(props.document.label)}
        </h2>
        <Show when={props.document.mayDesign}>
          <CreateForm {...props} />
        </Show>
      </div>
      <Show
        when={(forms.data ?? []).length > 0}
        fallback={<p class={layout.emptyCollection}>{t("noForms")}</p>}
      >
        <div class={layout.tableWrap}>
          <table class={layout.table}>
            <thead>
              <tr>
                <th scope="col">{t("formName")}</th>
                <th scope="col">{t("published")}</th>
                <th scope="col" class={styles.spare}>
                  {t("changed")}
                </th>
                <th scope="col">
                  <VisuallyHidden>{t("open")}</VisuallyHidden>
                </th>
              </tr>
            </thead>
            <tbody>
              <For each={forms.data} keyed={(form) => form.id}>
                {(form) => <FormRow {...props} form={form()} />}
              </For>
            </tbody>
          </table>
        </div>
      </Show>
    </section>
  )
}

function DocumentList(props: Omit<FormsProps, "document">) {
  const scope = useContext(ApiRuntime)
  const { t } = useSpeech()
  const documents = createDocumentsQuery(scope)

  return (
    <For
      each={documents.data ?? []}
      fallback={<p class={layout.emptyCollection}>{t("noDocuments")}</p>}
    >
      {(document) => (
        <Waiting>
          <DocumentForms document={document} onOpen={props.onOpen} />
        </Waiting>
      )}
    </For>
  )
}

export function FormsHome(props: Omit<FormsProps, "document">) {
  const { t, language, change } = useSpeech()

  return (
    <div class={styles.home}>
      <header class={layout.workspaceHeading}>
        <div class={layout.workspaceTitle}>
          <a href="/">{t("home")}</a>
          <h1 class={typography.pageTitle}>{t("title")}</h1>
          <p class={layout.workspaceDescription}>{t("intro")}</p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          lang={language() === "id" ? "en" : "id"}
          onClick={() => change(language() === "id" ? "en" : "id")}
        >
          {t("otherLanguage")}
        </Button>
      </header>
      <Waiting>
        <DocumentList onOpen={props.onOpen} />
      </Waiting>
    </div>
  )
}
