import type { FormTemplate, TemplateNode, TextStyle } from "./template.ts"

/** What a host has to add to the engine before a template can be drawn. */

export type FontFamily = TextStyle["font"]

const nodesIn = (node: TemplateNode): ReadonlyArray<TemplateNode> =>
  node.kind === "group" ? [node, ...node.children.flatMap(nodesIn)] : [node]

/** Every node of a template: on its master pages, in its sections, and inside groups. */
export const nodesOf = (template: FormTemplate): ReadonlyArray<TemplateNode> =>
  template.sections.flatMap((section) =>
    [...section.masters.flatMap((master) => master.children), ...section.children].flatMap(nodesIn),
  )

const fontsOfNode = (node: TemplateNode): ReadonlyArray<FontFamily | undefined> => [
  node.text?.font,
  ...(node.kind === "field" ? [node.labelText?.font] : []),
  ...(node.kind === "table"
    ? [node.header?.text?.font, ...node.columns.map((column) => column.text?.font)]
    : []),
]

/** The font families a template needs. Sans always is one: it prints the status mark. */
export const familiesOf = (template: FormTemplate): ReadonlySet<FontFamily> => {
  const named = [
    template.text?.font,
    ...template.styles.map((style) => style.text.font),
    ...nodesOf(template).flatMap(fontsOfNode),
  ]

  return new Set<FontFamily>(["sans", ...named.filter((family) => family !== undefined)])
}

/** The names of the images a template places. */
export const imagesOf = (template: FormTemplate): ReadonlySet<string> =>
  new Set(
    nodesOf(template).flatMap((node) =>
      node.kind === "image" && node.image !== undefined ? [node.image] : [],
    ),
  )
