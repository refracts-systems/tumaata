import type { IconName } from "../../ui/icons/index.ts"
import { layers, sizes } from "./arrange.ts"
import type { Speech } from "./language.ts"
import type { ObjectKind } from "./library.ts"
import {
  type Alignment,
  alignments,
  alignNodes,
  isPlaced,
  replaceNode,
  siblings,
  type Table,
  withColumn,
} from "./model.ts"
import type { Designer } from "./state.ts"
import { desks, grids } from "./view.ts"
import { alignmentWords, objectWords } from "./words.ts"

/** Everything the menus, the tools, and the keys can do, said once. */

export interface Command {
  readonly label: string
  readonly icon?: IconName
  readonly shortcut?: string
  /** Given for a command that turns something on and off. */
  readonly pressed?: boolean
  readonly disabled?: boolean
  readonly run: () => void
}

/** What the file menu needs from the screen that keeps the form. */
export interface Filing {
  readonly mayPublish: boolean
  readonly maySave: () => boolean
  readonly save: () => void
  readonly publish: () => void
  readonly importFile: () => void
  readonly exportFile: () => void
  readonly source: () => void
  readonly leave: () => void
  readonly nameBlock: () => void
}

const alignmentIcons: Record<Alignment, IconName> = {
  left: "editor.left",
  center: "editor.center",
  right: "editor.right",
  top: "editor.top",
  middle: "editor.middle",
  bottom: "editor.bottom",
  spread_x: "editor.spread-across",
  spread_y: "editor.spread-down",
}

const layerWords = {
  front: { word: "front", icon: "editor.front", shortcut: "mod+shift+]" },
  forward: { word: "forwardOne", icon: "editor.front", shortcut: "mod+]" },
  backward: { word: "backwardOne", icon: "editor.back", shortcut: "mod+[" },
  back: { word: "back", icon: "editor.back", shortcut: "mod+shift+[" },
} as const

const sizeWords = {
  width: { word: "sameWidth", icon: "editor.same-width" },
  height: { word: "sameHeight", icon: "editor.same-height" },
} as const

const hasSelectedWords = () => (globalThis.getSelection()?.toString() ?? "") !== ""

const createViewCommands = ({ view, open }: Designer, { t, language, change }: Speech) => ({
  desks: () =>
    desks.map((desk) => ({
      label: t(desk),
      pressed: view.desk() === desk,
      run: () => open(desk),
    })),
  rulers: (): Command => ({
    label: t("rulers"),
    icon: "editor.rulers",
    pressed: view.rulers(),
    run: () => view.setRulers((on) => !on),
  }),
  grid: (): Command => ({
    label: t("grid"),
    icon: "editor.grid",
    pressed: view.grid(),
    run: () => view.setGrid((on) => !on),
  }),
  gridSizes: () =>
    grids.map((size) => ({
      label: `${t("gridSize")} ${size} mm`,
      pressed: view.gridSize() === size,
      run: () => {
        view.setGridSize(size)
        view.setGrid(true)
      },
    })),
  snaps: (): Command => ({
    label: t("snaps"),
    icon: "editor.snap",
    pressed: view.snaps(),
    run: () => view.setSnaps((on) => !on),
  }),
  edges: (): Command => ({
    label: t("edges"),
    icon: "editor.edges",
    pressed: view.edges(),
    run: () => view.setEdges((on) => !on),
  }),
  names: (): Command => ({
    label: t("names"),
    icon: "editor.names",
    pressed: view.names(),
    run: () => view.setNames((on) => !on),
  }),
  zoomIn: (): Command => ({
    label: t("zoomIn"),
    icon: "editor.zoom-in",
    run: () => view.zoomIn(),
  }),
  zoomOut: (): Command => ({
    label: t("zoomOut"),
    icon: "editor.zoom-out",
    run: () => view.zoomOut(),
  }),
  actualSize: (): Command => ({ label: t("actualSize"), run: () => view.setZoom("1") }),
  fitWidth: (): Command => ({ label: t("fitWidth"), run: () => view.setZoom("fit") }),
  language: (): Command => ({
    label: t("otherLanguage"),
    run: () => change(language() === "id" ? "en" : "id"),
  }),
})

const createEditCommands = (designer: Designer, { t }: Speech) => {
  const none = () => !designer.mayDesign || designer.selection().length === 0

  const nodes = () =>
    designer.selection().flatMap((id) => {
      const part = designer.parts().get(id)

      return part?.kind === "node" ? [part.value] : []
    })

  const allHidden = () => nodes().length > 0 && nodes().every((node) => node.hidden === true)

  return {
    undo: (): Command => ({
      label: t("undo"),
      icon: "editor.undo",
      shortcut: "mod+z",
      disabled: !designer.canUndo(),
      run: () => designer.undo(),
    }),
    redo: (): Command => ({
      label: t("redo"),
      icon: "editor.redo",
      shortcut: "mod+y",
      disabled: !designer.canRedo(),
      run: () => designer.redo(),
    }),
    cut: (): Command => ({
      label: t("cut"),
      icon: "editor.cut",
      shortcut: "mod+x",
      disabled: none() || nodes().length === 0 || hasSelectedWords(),
      run: () => designer.cut(),
    }),
    copy: (): Command => ({
      label: t("copyParts"),
      icon: "action.copy",
      shortcut: "mod+c",
      disabled: nodes().length === 0 || hasSelectedWords(),
      run: () => designer.copy(),
    }),
    paste: (): Command => ({
      label: t("paste"),
      icon: "editor.paste",
      shortcut: "mod+v",
      disabled: !designer.mayDesign || !designer.mayPaste(),
      run: () => designer.paste(),
    }),
    duplicate: (): Command => ({
      label: t("copy"),
      icon: "editor.duplicate",
      shortcut: "mod+d",
      disabled: none() || nodes().length === 0,
      run: () => designer.duplicate(designer.selection()),
    }),
    remove: (): Command => ({
      label: t("remove"),
      icon: "action.delete",
      shortcut: "delete",
      disabled: none(),
      run: () => designer.remove(designer.selection()),
    }),
    chooseAll: (): Command => ({
      label: t("chooseAll"),
      shortcut: "mod+a",
      disabled: !designer.onPages(),
      run: () => designer.chooseAll(),
    }),
    hide: (): Command => ({
      label: t("hide"),
      pressed: allHidden(),
      disabled: none() || nodes().length === 0,
      run: () => designer.hide(designer.selection(), !allHidden()),
    }),
  }
}

const createArrangeCommands = (designer: Designer, { t, say }: Speech, filing: Filing) => {
  const together = () =>
    designer.mayDesign ? siblings(designer.parts(), designer.selection()) : []

  const several = () => together().length > 1
  const placed = () => together().length > 0 && together().every((part) => isPlaced(part.within))

  const loneGroup = () => (designer.mayDesign ? designer.loneGroup() : undefined)

  return {
    align: () =>
      alignments.map((alignment): Command => ({
        label: say(alignmentWords[alignment]),
        icon: alignmentIcons[alignment],
        disabled: !several() || !placed(),
        run: () =>
          designer.change((template) =>
            alignNodes(template, designer.selection(), alignment, designer.rects()),
          ),
      })),
    alike: () =>
      sizes.map((size): Command => ({
        label: t(sizeWords[size].word),
        icon: sizeWords[size].icon,
        disabled: !several(),
        run: () => designer.sizeAlike(size),
      })),
    layers: () =>
      layers.map((layer): Command => ({
        label: t(layerWords[layer].word),
        icon: layerWords[layer].icon,
        shortcut: layerWords[layer].shortcut,
        disabled: !placed(),
        run: () => designer.restack(layer),
      })),
    group: (): Command => ({
      label: t("group"),
      icon: "editor.group",
      shortcut: "mod+g",
      disabled: !several(),
      run: () => designer.group(),
    }),
    ungroup: (): Command => ({
      label: t("ungroup"),
      icon: "editor.ungroup",
      shortcut: "mod+shift+g",
      disabled: loneGroup() === undefined,
      run: () => {
        const group = loneGroup()

        if (group !== undefined) designer.ungroup(group.id)
      },
    }),
    makeBlock: (): Command => ({
      label: t("makeBlock"),
      disabled: loneGroup() === undefined && !several(),
      run: filing.nameBlock,
    }),
  }
}

const createInsertCommands = (designer: Designer, { t, say }: Speech) => {
  const tables = () =>
    [...designer.parts().values()].flatMap((part) =>
      part.kind === "node" && part.value.kind === "table"
        ? [{ id: part.id, table: part.value }]
        : [],
    )

  /** The table a table command is about: the chosen one, or the only one there is. */
  const table = (): Table | undefined => {
    const found = tables()
    const chosen = found.find(({ id }) => designer.selection().includes(id))

    return (chosen ?? (found.length === 1 ? found[0] : undefined))?.table
  }

  const longer = () => {
    const now = table()

    return now === undefined
      ? undefined
      : withColumn(designer.template(), now, designer.choices(now.id, now.list))
  }

  return {
    object: (object: ObjectKind): Command => ({
      label: say(objectWords[object]),
      disabled: !designer.mayDesign,
      run: () => designer.add({ kind: "object", object }),
    }),
    section: (): Command => ({
      label: t("addSection"),
      disabled: !designer.mayDesign,
      run: () => designer.addSection(t("sectionName")),
    }),
    master: (): Command => ({
      label: t("addMaster"),
      disabled: !designer.mayDesign,
      run: () => designer.addMaster(t("masterName")),
    }),
    column: (): Command => ({
      label: t("addColumn"),
      disabled: !designer.mayDesign || longer() === undefined,
      run: () => {
        const next = longer()

        if (next !== undefined) designer.change((template) => replaceNode(template, next))
      },
    }),
    tables: () =>
      tables().map(({ id, table: one }, index): Command => ({
        label: `${t("chooseTable")}: ${one.name ?? index + 1}`,
        run: () => designer.select([id]),
      })),
  }
}

const createFileCommands = (designer: Designer, { t }: Speech, filing: Filing) => ({
  save: (): Command => ({
    label: t("save"),
    icon: "action.save",
    shortcut: "mod+s",
    disabled: !filing.maySave(),
    run: filing.save,
  }),
  publish: (): Command => ({
    label: t("publish"),
    disabled: !filing.mayPublish,
    run: filing.publish,
  }),
  importFile: (): Command => ({
    label: t("importFile"),
    disabled: !designer.mayDesign,
    run: filing.importFile,
  }),
  exportFile: (): Command => ({ label: t("exportFile"), run: filing.exportFile }),
  source: (): Command => ({ label: t("formSource"), run: filing.source }),
  previewPdf: (): Command => ({ label: t("previewPdf"), run: () => designer.open("pdf") }),
  leave: (): Command => ({ label: t("backToList"), run: filing.leave }),
})

export const createCommands = (designer: Designer, speech: Speech, filing: Filing) => ({
  file: createFileCommands(designer, speech, filing),
  edit: createEditCommands(designer, speech),
  view: createViewCommands(designer, speech),
  insert: createInsertCommands(designer, speech),
  arrange: createArrangeCommands(designer, speech, filing),
})

export type Commands = ReturnType<typeof createCommands>

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && target.closest("input, textarea, select") !== null

type Key = (commands: Commands, designer: Designer) => Command

/** With Ctrl or Cmd. These work while typing too, because an input holds no value of its own. */
const everywhere = new Map<string, Key>([
  ["s", ({ file }) => file.save()],
  ["z", ({ edit }) => edit.undo()],
  ["shift+z", ({ edit }) => edit.redo()],
  ["y", ({ edit }) => edit.redo()],
])

const layerAt =
  (index: number): Key =>
  ({ arrange }) =>
    arrange.layers()[index]!

const onParts = new Map<string, Key>([
  ["d", ({ edit }) => edit.duplicate()],
  ["a", ({ edit }) => edit.chooseAll()],
  ["g", ({ arrange }) => arrange.group()],
  ["shift+g", ({ arrange }) => arrange.ungroup()],
  ["shift+]", layerAt(0)],
  ["]", layerAt(1)],
  ["[", layerAt(2)],
  ["shift+[", layerAt(3)],
])

/** The browser keeps these when there is no part to take or put, so words can still be copied. */
const clipKeys = new Map<string, Key>([
  ["c", ({ edit }) => edit.copy()],
  ["x", ({ edit }) => edit.cut()],
  ["v", ({ edit }) => edit.paste()],
])

const plain = new Map<string, Key>([
  ["Delete", ({ edit }) => edit.remove()],
  ["Backspace", ({ edit }) => edit.remove()],
  [
    "Escape",
    (_, designer) => ({
      label: "",
      run: () => {
        const parent = designer.selected()?.parent ?? null
        designer.select(parent === null ? [] : [parent])
      },
    }),
  ],
])

/** The brackets by their place on the keyboard, because Shift turns them into braces. */
const brackets = new Map([
  ["BracketLeft", "["],
  ["BracketRight", "]"],
])

const nameOf = (event: KeyboardEvent) =>
  `${event.shiftKey ? "shift+" : ""}${brackets.get(event.code) ?? event.key.toLowerCase()}`

const withControl = (key: string, typing: boolean) =>
  everywhere.get(key) ?? (typing ? undefined : (onParts.get(key) ?? clipKeys.get(key)))

const keyFor = (event: KeyboardEvent): Key | undefined => {
  const typing = isTyping(event.target)

  if (event.ctrlKey || event.metaKey) return withControl(nameOf(event), typing)

  return typing ? undefined : plain.get(event.key)
}

/** A dialog or a menu over the designer has the keys to itself. */
const isCovered = () => document.querySelector('[role="dialog"], [role="menu"]') !== null

/** Runs the command of a key press, and says whether the browser should leave the press alone. */
export const pressed = (event: KeyboardEvent, commands: Commands, designer: Designer) => {
  const key = keyFor(event)

  if (key === undefined || isCovered()) return false
  const command = key(commands, designer)

  if (command.disabled === true) return ![...clipKeys.values()].includes(key)
  command.run()

  return true
}
