import {
  childrenOf,
  type FormTemplate,
  type NamedStyle,
  type TemplateNode,
} from "../../../../../framework/foundation/document-template/mod.ts"
import { type NodePart, partsOf } from "./model.ts"

/** Parts that were copied, with the named styles they follow, so another form can take them. */
export interface Clip {
  readonly nodes: ReadonlyArray<TemplateNode>
  readonly styles: ReadonlyArray<typeof NamedStyle.Type>
}

const styleNames = (node: TemplateNode): ReadonlyArray<string> => [
  ...(node.style === undefined ? [] : [node.style]),
  ...childrenOf(node).flatMap(styleNames),
]

export const clipOf = (template: FormTemplate, nodes: ReadonlyArray<TemplateNode>): Clip => {
  const used = new Set(nodes.flatMap(styleNames))

  return { nodes, styles: template.styles.filter((style) => used.has(style.id)) }
}

/** The template with the styles it lacks. A style it already has keeps its own look. */
export const withStylesOf = (template: FormTemplate, clip: Clip): FormTemplate => {
  const known = new Set(template.styles.map((style) => style.id))
  const missing = clip.styles.filter((style) => !known.has(style.id))

  return missing.length === 0 ? template : { ...template, styles: [...template.styles, ...missing] }
}

/** The nodes a little lower and to the right, so a copy does not hide what it copies. */
export const besideOriginal = (nodes: ReadonlyArray<TemplateNode>): ReadonlyArray<TemplateNode> =>
  nodes.map((node) =>
    node.at === undefined
      ? node
      : { ...node, at: { ...node.at, x: node.at.x + 4, y: node.at.y + 4 } },
  )

export interface Block {
  readonly id: string
  readonly name: string
  readonly clip: Clip
}

const isBlock = (part: NodePart) => part.value.kind === "group" && part.value.name !== undefined

/** The groups a person named: a form offers them to every other form of its document type. */
export const blocksOf = (template: FormTemplate): ReadonlyArray<Block> =>
  [...partsOf(template).values()].flatMap((part) =>
    part.kind === "node" && isBlock(part)
      ? [{ id: part.id, name: part.value.name!, clip: clipOf(template, [part.value]) }]
      : [],
  )
