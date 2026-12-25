import { createMemo, createSignal, For, Show, useContext } from "solid-js"
import {
  type FormTemplate,
  isSimple,
} from "../../../../../framework/foundation/document-template/mod.ts"
import { ApiRuntime, runRequest } from "../../shared/runtime.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { Icon, type IconName } from "../../ui/icons/index.ts"
import { DockTabs } from "../../ui/primitives/dock-tabs.tsx"
import { Input } from "../../ui/primitives/input.tsx"
import { bindingsOf } from "./bindings.ts"
import { blocksOf } from "./clip.ts"
import { PropertyGroup } from "./controls.tsx"
import { Waiting } from "./home.tsx"
import { useSpeech } from "./language.ts"
import { objectShelves } from "./library.ts"
import { type FieldChoice, isList } from "./model.ts"
import { fieldIcons, objectIcons } from "./names.ts"
import { createTemplatesQuery } from "./queries.ts"
import { getTemplate, type TemplateSummary } from "./service.ts"
import { type LibraryItem, useDesigner } from "./state.ts"
import { objectWords } from "./words.ts"

/** What can be put on a page: objects, the data of the document, and blocks of other forms. */

function Tile(props: {
  readonly item: LibraryItem
  readonly icon: IconName
  readonly label: string
  /** The whole name, where the list shows only its last part. */
  readonly name?: string
  readonly used?: boolean
}) {
  const designer = useDesigner()
  const { t } = useSpeech()

  return (
    <li>
      <button
        type="button"
        class={styles.tile}
        aria-label={props.name ?? props.label}
        title={props.used ? `${props.name ?? props.label} (${t("used")})` : undefined}
        disabled={!designer.mayDesign}
        draggable="true"
        onClick={() => designer.add(props.item)}
        onDragStart={(event) => {
          event.dataTransfer?.setData("text/plain", props.label)
          designer.drag(props.item)
        }}
        onDragEnd={() => designer.drag(null)}
      >
        <Icon name={props.icon} size="sm" />
        <span class={styles.tileName}>{props.label}</span>
        <Show when={props.used}>
          <span class={styles.usedMark} aria-hidden="true" />
        </Show>
      </button>
    </li>
  )
}

function ObjectsTab() {
  const { t, say } = useSpeech()

  return (
    <>
      <p class={styles.note}>{t("objectsNote")}</p>
      <For each={objectShelves}>
        {(shelf) => (
          <PropertyGroup title={t(shelf.name)}>
            <ul class={styles.tiles}>
              <For each={shelf.objects}>
                {(object) => (
                  <Tile
                    item={{ kind: "object", object }}
                    icon={objectIcons[object]}
                    label={say(objectWords[object])}
                  />
                )}
              </For>
            </ul>
          </PropertyGroup>
        )}
      </For>
    </>
  )
}

interface FieldGroup {
  readonly name: string
  readonly choices: ReadonlyArray<FieldChoice>
}

/** Neighbours that stand under the same name, such as the fields of one party. */
const grouped = (
  choices: ReadonlyArray<FieldChoice>,
  nameOf: (choice: FieldChoice) => string,
): ReadonlyArray<FieldGroup> => {
  const groups = new Map<string, ReadonlyArray<FieldChoice>>()

  for (const choice of choices) {
    const name = nameOf(choice)
    groups.set(name, [...(groups.get(name) ?? []), choice])
  }

  return [...groups].map(([name, own]) => ({ name, choices: own }))
}

function DataTab() {
  const designer = useDesigner()
  const { t, say } = useSpeech()
  const [search, setSearch] = createSignal("")
  const used = createMemo(() => new Set(bindingsOf(designer.parts()).map(({ field }) => field)))

  /** The fields that can be named where the next object would go. */
  const found = () => {
    const wanted = search().trim().toLowerCase()
    const at = designer.selection().at(-1) ?? null

    return designer
      .choices(at)
      .filter(({ path, label }) => `${path} ${say(label)}`.toLowerCase().includes(wanted))
  }

  /** The label of a field in a group starts with the name of the group. */
  const parentOf = ({ label, field }: FieldChoice) =>
    say(label).slice(0, -(say(field.label).length + 2))

  const nameOf = (choice: FieldChoice) =>
    isList(choice) ? `${say(choice.label)} · ${t("listOf")}` : say(choice.label)

  return (
    <>
      <p class={styles.note}>{t("dataNote")}</p>
      <Input
        compact
        type="search"
        aria-label={t("findField")}
        placeholder={t("findField")}
        value={search()}
        onInput={(event) => setSearch(event.currentTarget.value)}
      />
      <For each={grouped(found(), parentOf)} keyed={({ name }) => name}>
        {(group) => (
          <PropertyGroup title={group().name === "" ? t("ofDocument") : group().name}>
            <ul class={styles.list}>
              <For each={group().choices} keyed={({ path }) => path}>
                {(choice) => (
                  <Tile
                    item={{ kind: "field", path: choice().path }}
                    icon={fieldIcons[choice().field.type]}
                    label={say(choice().field.label)}
                    name={nameOf(choice())}
                    used={used().has(choice().path)}
                  />
                )}
              </For>
            </ul>
          </PropertyGroup>
        )}
      </For>
    </>
  )
}

function BlocksOf(props: { readonly template: FormTemplate }) {
  const { t } = useSpeech()

  return (
    <Show
      when={blocksOf(props.template).length > 0}
      fallback={<p class={styles.note}>{t("noBlocks")}</p>}
    >
      <ul class={styles.list}>
        <For each={blocksOf(props.template)} keyed={({ id }) => id}>
          {(block) => (
            <Tile
              item={{ kind: "block", clip: block().clip }}
              icon="form.positioned"
              label={block().name}
            />
          )}
        </For>
      </ul>
    </Show>
  )
}

/** Another form of the same document type. It is read when a person opens it here. */
function OtherForm(props: { readonly form: TemplateSummary }) {
  const scope = useContext(ApiRuntime)
  const designer = useDesigner()
  const { t } = useSpeech()
  const [template, setTemplate] = createSignal<FormTemplate | null>(null)
  const [failed, setFailed] = createSignal(false)

  const load = () => {
    if (template() !== null) return
    setFailed(false)

    runRequest(scope, getTemplate(designer.contract.type, props.form.id)).then(
      ({ draft }) => (isSimple(draft) ? setFailed(true) : setTemplate(draft)),
      () => setFailed(true),
    )
  }

  return (
    <details
      class={styles.group}
      onToggle={(event) => {
        if (event.currentTarget.open) load()
      }}
    >
      <summary class={styles.groupTitle}>{props.form.name}</summary>
      <Show
        when={template()}
        fallback={<p role="status">{failed() ? t("notLoaded") : t("loading")}</p>}
      >
        {(loaded) => <BlocksOf template={loaded()} />}
      </Show>
    </details>
  )
}

function OtherForms() {
  const scope = useContext(ApiRuntime)
  const designer = useDesigner()
  const forms = createTemplatesQuery(scope, designer.contract.type)

  // A simple form has no parts to take, only settings.
  const others = () =>
    (forms.data ?? []).filter((form) => form.level === "advanced" && form.id !== designer.formId)

  return <For each={others()}>{(form) => <OtherForm form={form} />}</For>
}

function BlocksTab() {
  const designer = useDesigner()
  const { t, say } = useSpeech()

  return (
    <>
      <p class={styles.note}>{t("blocksNote")}</p>
      <PropertyGroup title={t("thisForm")}>
        <BlocksOf template={designer.template()} />
      </PropertyGroup>
      <For each={designer.starters}>
        {(starter) => (
          <PropertyGroup closed title={say(starter.name)}>
            <BlocksOf template={starter.template} />
          </PropertyGroup>
        )}
      </For>
      <Waiting>
        <OtherForms />
      </Waiting>
    </>
  )
}

export function LibraryDock() {
  const { t } = useSpeech()

  return (
    <DockTabs
      label={t("library")}
      items={[
        { value: "objects", label: t("objects"), content: () => <ObjectsTab /> },
        { value: "data", label: t("data"), content: () => <DataTab /> },
        { value: "blocks", label: t("blocks"), content: () => <BlocksTab /> },
      ]}
    />
  )
}
