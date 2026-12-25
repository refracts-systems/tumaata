import type {
  DocumentField,
  GroupNode,
  TemplateNode,
} from "../../../../../framework/foundation/document-template/mod.ts"
import type { IconName } from "../../ui/icons/index.ts"
import { useSpeech } from "./language.ts"
import type { ObjectKind } from "./library.ts"
import type { Part } from "./model.ts"
import { useDesigner } from "./state.ts"
import { objectWords } from "./words.ts"

/** What a part and a field are called and drawn as, wherever the designer lists them. */

/** A rectangle is a frame with nothing in it, until something is put there. */
const layoutOf = ({ layout, children }: GroupNode) =>
  layout === "positioned" && children.length === 0 ? "rectangle" : layout

const objectOf = (node: TemplateNode): ObjectKind => {
  if (node.kind !== "group") return node.kind

  return node.repeat === undefined ? layoutOf(node) : "repeat"
}

export const objectIcons: Record<ObjectKind, IconName> = {
  text: "form.text",
  field: "form.field",
  table: "form.table",
  image: "form.image",
  barcode: "form.barcode",
  line: "form.line",
  rectangle: "form.rectangle",
  ellipse: "form.ellipse",
  signature: "form.signature",
  space: "form.space",
  page_break: "form.page-break",
  flow: "form.flow",
  row: "form.row",
  columns: "form.columns",
  positioned: "form.positioned",
  repeat: "form.repeat",
}

export const partIcon = (part: Part): IconName => {
  if (part.kind === "node") return objectIcons[objectOf(part.value)]

  return part.kind === "section" ? "form.section" : "form.master"
}

export const fieldIcons: Record<DocumentField["type"], IconName> = {
  text: "form.text",
  number: "field.number",
  money: "field.money",
  date: "field.date",
  code: "field.code",
  group: "form.flow",
  list: "form.repeat",
}

/** The words of a text name it best when the person gave it no name. */
export const usePartName = () => {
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
export const useKindName = () => {
  const { t, say } = useSpeech()

  return (part: Part) => {
    if (part.kind === "node") return say(objectWords[objectOf(part.value)])

    return t(part.kind === "section" ? "sectionName" : "masterName")
  }
}
