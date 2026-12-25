import { useQueryClient } from "@tanstack/solid-query"
import type { JSX } from "@solidjs/web"
import { createSignal, Errored, For, Loading, Show, useContext } from "solid-js"
import { ApiRuntime, runRequest } from "../../shared/runtime.ts"
import { serverQueryKey } from "../../shared/server-query.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { layout } from "../../ui/foundations/layout.ts"
import { typography } from "../../ui/foundations/typography.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { Dialog, DialogCloseButton } from "../../ui/primitives/dialog.tsx"
import { VisuallyHidden } from "../../ui/primitives/visually-hidden.tsx"
import { useSpeech } from "./language.ts"
import { NewForm } from "./new-form.tsx"
import { createDocumentsQuery, createFieldsQuery, createTemplatesQuery } from "./queries.ts"
import { archiveTemplate, type TemplateDocument, type TemplateSummary } from "./service.ts"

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
        {t(props.form.level)}
        <Show when={props.form.origin}>
          {(origin) => (
            <span class={layout.mutedLine}>
              {t("skeleton")} {origin().name}, {t("revision").toLowerCase()} {origin().revision}
            </span>
          )}
        </Show>
      </td>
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

function CreateForm(props: FormsProps & { readonly forms: ReadonlyArray<TemplateSummary> }) {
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
          forms={props.forms}
          onCreated={(form) => {
            void forget()
            props.onOpen(documentType, form.id)
          }}
        />
      )}
    </Show>
  )
}

/** Each simple form, with the advanced ones that started from it right below it. */
const inFamilies = (forms: ReadonlyArray<TemplateSummary>) => {
  const listed = new Set(forms.map(({ id }) => id))
  const isChild = ({ origin }: TemplateSummary) => origin !== null && listed.has(origin.id)

  return forms
    .filter((form) => !isChild(form))
    .toSorted((one, other) => Number(one.level === "advanced") - Number(other.level === "advanced"))
    .flatMap((form) => [form, ...forms.filter(({ origin }) => origin?.id === form.id)])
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
          <CreateForm {...props} forms={forms.data ?? []} />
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
                <th scope="col">{t("level")}</th>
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
              <For each={inFamilies(forms.data ?? [])} keyed={(form) => form.id}>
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
