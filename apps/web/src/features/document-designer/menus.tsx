import { MenuBar, type MenuOfCommands } from "../../ui/primitives/menu-bar.tsx"
import type { Commands } from "./commands.ts"
import { useSpeech } from "./language.ts"
import { objectShelves } from "./library.ts"

/** Every command of the designer by its name, for whoever does not know the icons yet. */
export function Menus(props: { readonly commands: Commands }) {
  const { t } = useSpeech()
  const { file, edit, view, insert, arrange } = props.commands

  const menus = (): ReadonlyArray<MenuOfCommands> => [
    {
      label: t("file"),
      groups: () => [
        [file.save(), file.publish()],
        [file.previewPdf(), file.importFile(), file.exportFile(), file.source()],
        [file.leave()],
      ],
    },
    {
      label: t("edit"),
      groups: () => [
        [edit.undo(), edit.redo()],
        [edit.cut(), edit.copy(), edit.paste(), edit.duplicate(), edit.remove()],
        [edit.chooseAll(), edit.hide()],
      ],
    },
    {
      label: t("view"),
      groups: () => [
        view.desks(),
        [view.rulers(), view.grid(), view.snaps(), view.edges(), view.names()],
        view.gridSizes(),
        [view.zoomIn(), view.zoomOut(), view.actualSize(), view.fitWidth()],
        [view.language()],
      ],
    },
    {
      label: t("insert"),
      groups: () => [
        ...objectShelves.map(({ objects }) => objects.map((object) => insert.object(object))),
        [insert.master(), insert.section()],
      ],
    },
    {
      label: t("table"),
      groups: () => [
        [{ ...insert.object("table"), label: t("newTable") }, insert.column()],
        ...(insert.tables().length === 0 ? [] : [insert.tables()]),
      ],
    },
    {
      label: t("arrange"),
      groups: () => [
        arrange.align(),
        arrange.alike(),
        arrange.layers(),
        [arrange.group(), arrange.ungroup(), arrange.makeBlock()],
      ],
    },
  ]

  return <MenuBar label={t("menus")} menus={menus()} />
}
