import { createMemo, createSignal, For, Show } from "solid-js"
import type { TemplateNode } from "../../../../../framework/foundation/document-template/mod.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { FormField } from "../../ui/primitives/form-field.tsx"
import { Input } from "../../ui/primitives/input.tsx"
import { Tabs } from "../../ui/primitives/tabs.tsx"
import { useSpeech } from "./language.ts"
import { objectKinds, type ObjectKind } from "./library.ts"
import { partBeside, isList, moveNode, type Part, shiftPart, spotAfter } from "./model.ts"
import { type LibraryItem, useDesigner } from "./state.ts"
import { objectWords } from "./words.ts"

/** The panels beside the page: what the form is made of, and what can be added. */

const objectOf = (node: TemplateNode): ObjectKind => {
  if (node.kind !== "group") return node.kind

  return node.repeat === undefined ? node.layout : "repeat"
}

/** The words of a text name it best when the person gave it no name. */
const usePartName = () => {
  const designer = useDesigner()
  const { say } = useSpeech()

  const spoken = (node: TemplateNode) => {
    if (node.kind === "field") return say(node.label)

    if (node.kind !== "text") return ""

    return node.runs
      .flatMap((run) => {
        if ("page" in run) return []

        return [say("text" in run ? run.text : designer.fieldLabel(node.id, run.field))]
      })
      .join(" ")
      .trim()
      .slice(0, 40)
  }

  return (part: Part) => {
    if (part.kind !== "node") return part.value.name
    const own = part.value.name ?? spoken(part.value)

    return own === "" ? say(objectWords[objectOf(part.value)]) : own
  }
}

/** What a part is, beside its name. */
const useKindName = () => {
  const { t, say } = useSpeech()

  return (part: Part) => {
    if (part.kind === "node") return say(objectWords[objectOf(part.value)])

    return t(part.kind === "section" ? "sectionName" : "masterName")
  }
}

const flag = (value: boolean) => (value ? "true" : "false")

const addsToChoice = (event: MouseEvent) => event.shiftKey || event.ctrlKey || event.metaKey

function TreeRow(props: { readonly part: Part; readonly onDrop: () => void }) {
  const designer = useDesigner()
  const name = usePartName()
  const kind = useKindName()
  const chosen = () => designer.selection().includes(props.part.id)

  return (
    <li
      role="treeitem"
      class={styles.treeRow}
      style={{ "--depth": String(props.part.depth) }}
      aria-level={props.part.depth + 1}
      aria-selected={flag(chosen())}
      data-part={props.part.id}
      tabindex={chosen() ? "0" : "-1"}
      draggable={flag(designer.mayDesign && props.part.kind === "node")}
      onDragStart={() => designer.select([props.part.id])}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault()
        props.onDrop()
      }}
      onClick={(event) => {
        if (addsToChoice(event)) designer.toggle(props.part.id)
        else designer.select([props.part.id])
      }}
    >
      <span class={styles.treeName}>{name(props.part)}</span>
      <Show when={name(props.part) !== kind(props.part)}>
        <span class={styles.rowDetail}>{kind(props.part)}</span>
      </Show>
    </li>
  )
}

const removing = new Set(["Delete", "Backspace"])

const directions = new Map([
  ["ArrowUp", -1],
  ["ArrowDown", 1],
  ["Home", Number.NEGATIVE_INFINITY],
  ["End", Number.POSITIVE_INFINITY],
])

function StructurePanel() {
  const designer = useDesigner()
  const { t } = useSpeech()
  const rows = createMemo(() => [...designer.parts().values()])
  let tree: HTMLUListElement | undefined

  const focusRow = (id: string) =>
    tree?.querySelector<HTMLElement>(`[data-part="${CSS.escape(id)}"]`)?.focus()

  const shiftChosen = (by: number) => {
    const id = designer.selection().at(-1)

    if (id !== undefined) designer.change((template) => shiftPart(template, id, by < 0 ? -1 : 1))
  }

  const chooseBeside = (by: number) => {
    const next = partBeside(rows(), designer.selection().at(-1), by)

    if (next === undefined) return
    designer.select([next.id])
    focusRow(next.id)
  }

  /** Arrows walk through the parts; with Alt they move the chosen one. */
  const walk = (event: KeyboardEvent) => {
    const by = directions.get(event.key)

    // The row is about to go, and the focus would go with it.
    if (removing.has(event.key)) tree?.focus()

    if (by === undefined) return
    event.preventDefault()

    if (event.altKey) shiftChosen(by)
    else chooseBeside(by)
  }

  const dropOn = (target: string) => {
    const item = designer.dragged()
    const spot = spotAfter(designer.template(), designer.parts(), target)

    if (item !== null) {
      designer.add(item, spot)

      return
    }

    const id = designer.selection()[0]

    if (id !== undefined && id !== target) {
      designer.change((template) => moveNode(template, id, spot))
    }
  }

  return (
    <div class={styles.fields}>
      <Show when={designer.mayDesign && designer.selection().length > 0}>
        <PartActions />
      </Show>
      <ul
        ref={(element) => {
          tree = element
        }}
        class={styles.tree}
        role="tree"
        aria-label={t("structure")}
        aria-multiselectable="true"
        tabindex={designer.selection().length === 0 ? "0" : "-1"}
        onKeyDown={walk}
      >
        <For each={rows()} keyed={(part) => part.id}>
          {(part) => <TreeRow part={part()} onDrop={() => dropOn(part().id)} />}
        </For>
      </ul>
      <Show when={designer.mayDesign}>
        <div class={styles.actions}>
          <Button size="sm" onClick={() => designer.addMaster(t("masterName"))}>
            {t("addMaster")}
          </Button>
          <Button size="sm" onClick={() => designer.addSection(t("sectionName"))}>
            {t("addSection")}
          </Button>
        </div>
      </Show>
    </div>
  )
}

function PartActions() {
  const designer = useDesigner()
  const { t } = useSpeech()
  const one = () => (designer.selection().length === 1 ? designer.selection()[0] : undefined)

  return (
    <div class={styles.actions}>
      <Show when={one()}>
        {(id) => (
          <>
            <Button
              size="sm"
              onClick={() => designer.change((template) => shiftPart(template, id(), -1))}
            >
              {t("moveUp")}
            </Button>
            <Button
              size="sm"
              onClick={() => designer.change((template) => shiftPart(template, id(), 1))}
            >
              {t("moveDown")}
            </Button>
          </>
        )}
      </Show>
      <Button size="sm" onClick={() => designer.duplicate(designer.selection())}>
        {t("copy")}
      </Button>
      <Button size="sm" onClick={() => designer.remove(designer.selection())}>
        {t("remove")}
      </Button>
    </div>
  )
}

function Tile(props: { readonly item: LibraryItem; readonly label: string }) {
  const designer = useDesigner()

  return (
    <li>
      <button
        type="button"
        class={styles.tile}
        disabled={!designer.mayDesign}
        draggable="true"
        onClick={() => designer.add(props.item)}
        onDragStart={(event) => {
          event.dataTransfer?.setData("text/plain", props.label)
          designer.drag(props.item)
        }}
        onDragEnd={() => designer.drag(null)}
      >
        {props.label}
      </button>
    </li>
  )
}

function ObjectsPanel() {
  const { t, say } = useSpeech()

  return (
    <div class={styles.fields}>
      <p class={styles.note}>{t("objectsNote")}</p>
      <ul class={styles.tiles}>
        <For each={objectKinds}>
          {(object) => <Tile item={{ kind: "object", object }} label={say(objectWords[object])} />}
        </For>
      </ul>
    </div>
  )
}

function DataPanel() {
  const designer = useDesigner()
  const { t, say } = useSpeech()
  const [search, setSearch] = createSignal("")

  /** The fields that can be named where the next object would go. */
  const found = () => {
    const wanted = search().trim().toLowerCase()
    const at = designer.selection().at(-1) ?? null

    return designer
      .choices(at)
      .filter(({ path, label }) => `${path} ${say(label)}`.toLowerCase().includes(wanted))
  }

  return (
    <div class={styles.fields}>
      <p class={styles.note}>{t("dataNote")}</p>
      <FormField label={say({ id: "Cari data", en: "Find a field" })}>
        {(control) => (
          <Input
            {...control}
            type="search"
            value={search()}
            onInput={(event) => setSearch(event.currentTarget.value)}
          />
        )}
      </FormField>
      <ul class={[styles.tree, styles.fields]}>
        <For each={found()} keyed={({ path }) => path}>
          {(choice) => (
            <Tile
              item={{ kind: "field", path: choice().path }}
              label={
                isList(choice()) ? `${say(choice().label)} · ${t("listOf")}` : say(choice().label)
              }
            />
          )}
        </For>
      </ul>
    </div>
  )
}

export function LibraryPanel() {
  const { t } = useSpeech()

  return (
    <aside class={[styles.panel, styles.panelStart]} aria-label={t("structure")}>
      <Tabs
        items={[
          { value: "structure", label: t("structure"), content: <StructurePanel /> },
          { value: "objects", label: t("objects"), content: <ObjectsPanel /> },
          { value: "data", label: t("data"), content: <DataPanel /> },
        ]}
      />
    </aside>
  )
}
