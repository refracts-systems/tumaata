import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { createSignal, For, Show, useContext } from "solid-js"
import {
  FormTemplate,
  type FormLevel,
  formLevels,
  startingForm,
} from "../../../../../framework/foundation/document-template/mod.ts"
import { RequestFailure } from "../../shared/api.ts"
import { ApiRuntime, runRequest } from "../../shared/runtime.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { Dialog } from "../../ui/primitives/dialog.tsx"
import { FormField } from "../../ui/primitives/form-field.tsx"
import { ChoiceField, TextField } from "./controls.tsx"
import { useSpeech } from "./language.ts"
import {
  createTemplate,
  developTemplate,
  type StoredTemplate,
  type TemplateFields,
  type TemplateSummary,
} from "./service.ts"
import type { WordName } from "./words.ts"

/** Starts a form: simple, or advanced from the skeleton of a simple one (ADR-0237). */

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

interface NewFormProps {
  readonly documentType: string
  readonly fields: TemplateFields
  readonly forms: ReadonlyArray<TemplateSummary>
  readonly onCreated: (form: StoredTemplate) => void
}

const levelNotes = { simple: "simpleChoice", advanced: "advancedChoice" } as const

interface Chosen {
  readonly name: string
  readonly level: FormLevel
  readonly skeleton: string
  readonly file: File | undefined
}

/** The skeleton of a simple form, or the standard one when none was chosen. */
const fromSkeleton = ({ documentType, fields, forms }: NewFormProps, chosen: Chosen) => {
  const { name } = chosen
  const origin = forms.find(({ id }) => id === chosen.skeleton)

  return origin === undefined
    ? createTemplate({ documentType, name, draft: fields.starters[0]!.template })
    : developTemplate({
        documentType,
        id: origin.id,
        expectedRevision: origin.revision,
        name,
      })
}

/** What the new form is made from. Undefined when the file is no form of this document type. */
const requestFor = async (props: NewFormProps, chosen: Chosen) => {
  const { documentType, fields } = props
  const { name, level, file } = chosen

  if (level === "simple") {
    const draft = startingForm(fields.contract, fields.frame)

    return createTemplate({ documentType, name, draft })
  }

  if (file === undefined) return fromSkeleton(props, chosen)
  const draft = await Effect.runPromise(readForm(file, documentType)).catch(() => undefined)

  return draft === undefined ? undefined : createTemplate({ documentType, name, draft })
}

export function NewForm(props: NewFormProps) {
  const scope = useContext(ApiRuntime)
  const { t, say } = useSpeech()
  const [name, setName] = createSignal("")
  const [level, setLevel] = createSignal<FormLevel>("simple")
  const [skeleton, setSkeleton] = createSignal("")
  const [file, setFile] = createSignal<File | undefined>(undefined)
  const [message, setMessage] = createSignal<WordName | null>(null)
  const [busy, setBusy] = createSignal(false)

  const create = async () => {
    setBusy(true)
    setMessage(null)

    try {
      const request = await requestFor(props, {
        name: name().trim(),
        level: level(),
        skeleton: skeleton(),
        file: file(),
      })

      if (request === undefined) setMessage("importFailed")
      else props.onCreated(await runRequest(scope, request))
    } catch (error) {
      setMessage(createFailure(error instanceof Error ? error : undefined))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog trigger={<span>{t("newForm")}</span>} triggerVariant="primary" title={t("newForm")}>
      <TextField label={t("formName")} maxLength={80} value={name()} onChange={setName} />
      <fieldset class={styles.fields}>
        <legend class={styles.itemName}>{t("level")}</legend>
        <For each={formLevels}>
          {(one) => (
            <label class={styles.check}>
              <input
                type="radio"
                name="form-level"
                class={styles.checkBox}
                checked={level() === one}
                onChange={() => setLevel(one)}
              />
              <span>
                <strong>{t(one)}</strong>. {t(levelNotes[one])}
              </span>
            </label>
          )}
        </For>
      </fieldset>
      <Show when={level() === "advanced"}>
        <ChoiceField
          label={t("skeleton")}
          value={skeleton()}
          options={[
            ...props.fields.starters
              .slice(0, 1)
              .map((one) => ({ value: "", label: say(one.name) })),
            ...props.forms
              .filter((form) => form.level === "simple")
              .map((form) => ({ value: form.id, label: form.name })),
          ]}
          onChange={setSkeleton}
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
      </Show>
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
