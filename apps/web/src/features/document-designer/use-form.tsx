import { createEffect, createSignal, Errored, For, Loading, Show, useContext } from "solid-js"
import { createPartyDirectoryQuery } from "../../shared/lookups.ts"
import { namesFrom } from "../../shared/party-names.ts"
import { ApiRuntime, runRequest } from "../../shared/runtime.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { Dialog } from "../../ui/primitives/dialog.tsx"
import { ChoiceField } from "./controls.tsx"
import { useSpeech } from "./language.ts"
import { createLegalEntitiesQuery, loadPrintLayouts } from "./queries.ts"
import { mayPrintWith, type PrintLayouts, printWithTemplate } from "./service.ts"
import type { WordName } from "./words.ts"

interface UseFormProps {
  readonly documentType: string
  readonly versionId: string
}

/** Makes a legal entity print with a published form, through one of its print layouts. */
export function UseFormDialog(props: UseFormProps) {
  const { t } = useSpeech()

  return (
    <Show when={mayPrintWith(props.documentType)}>
      <Dialog trigger={<span>{t("use")}</span>} title={t("use")} description={t("useNote")}>
        <Errored fallback={<p role="alert">{t("notLoaded")}</p>}>
          <Loading fallback={<p role="status">{t("loading")}</p>}>
            <EntityChoice {...props} />
          </Loading>
        </Errored>
      </Dialog>
    </Show>
  )
}

function EntityChoice(props: UseFormProps) {
  const scope = useContext(ApiRuntime)
  const { t } = useSpeech()
  const entities = createLegalEntitiesQuery(scope)
  const directory = createPartyDirectoryQuery(scope)
  const [entity, setEntity] = createSignal("")
  const names = () => namesFrom(directory.data ?? []).legalEntities

  return (
    <div class={styles.fields}>
      <ChoiceField
        label={t("legalEntity")}
        value={entity()}
        options={[
          { value: "", label: t("chooseEntity") },
          ...(entities.data ?? []).map(({ legalEntityId }) => ({
            value: legalEntityId,
            label: names().get(legalEntityId) ?? legalEntityId,
          })),
        ]}
        onChange={setEntity}
      />
      <For each={entity() === "" ? [] : [entity()]}>
        {(legalEntityId) => <LayoutChoice {...props} legalEntityId={legalEntityId} />}
      </For>
    </div>
  )
}

function LayoutChoice(props: UseFormProps & { readonly legalEntityId: string }) {
  const scope = useContext(ApiRuntime)
  const { t } = useSpeech()
  const [layouts, setLayouts] = createSignal<PrintLayouts | null>(null)
  const [chosen, setChosen] = createSignal("")
  const [message, setMessage] = createSignal<WordName | null>(null)
  const [busy, setBusy] = createSignal(false)

  createEffect(
    () => [props.documentType, props.legalEntityId] as const,
    ([documentType, legalEntityId]) => {
      loadPrintLayouts(scope, documentType, legalEntityId).then(
        (found) => {
          setLayouts(found)
          setChosen(found.layouts[0]?.id ?? "")
        },
        () => setMessage("notLoaded"),
      )
    },
  )

  const use = async (known: PrintLayouts) => {
    setBusy(true)
    setMessage(null)

    try {
      await runRequest(
        scope,
        printWithTemplate({
          documentType: props.documentType,
          legalEntityId: props.legalEntityId,
          formVersionId: props.versionId,
          layouts: known,
          layoutId: chosen() === "" ? undefined : chosen(),
        }),
      )
      setMessage("useDone")
    } catch {
      setMessage("notSaved")
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Show when={layouts()}>
        {(known) => (
          <>
            <ChoiceField
              label={t("layout")}
              value={chosen()}
              options={
                known().layouts.length === 0
                  ? [{ value: "", label: t("defaultLayout") }]
                  : known().layouts.map(({ id, name }) => ({ value: id, label: name }))
              }
              onChange={(layoutId) => {
                setChosen(layoutId)
                setMessage(null)
              }}
            />
            <Button
              variant="primary"
              loading={busy()}
              disabled={message() === "useDone"}
              onClick={() => void use(known())}
            >
              {t("use")}
            </Button>
          </>
        )}
      </Show>
      <Show when={message()}>
        {(word) => <p role={word() === "useDone" ? "status" : "alert"}>{t(word())}</p>}
      </Show>
    </>
  )
}
