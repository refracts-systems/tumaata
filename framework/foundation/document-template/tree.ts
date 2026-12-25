import type {
  FormTemplate,
  GroupNode,
  MasterPage,
  Placement,
  Section,
  TemplateNode,
} from "./template.ts"

/**
 * A template as a tree of parts: pure functions from one template to the next, for the designer and
 * for edits by id. A part is a section, a master page, or a node; its id is unique in the template.
 */

/** What holds a node, which decides how the node gets its place. */
export type Within = "section" | "master" | GroupNode["layout"]

interface PartPlace {
  readonly id: string
  readonly parent: string | null
  readonly index: number
  readonly depth: number
  /** The lists its ancestors repeat over, the outermost first. */
  readonly lists: ReadonlyArray<string>
}

export type NodePart = PartPlace & {
  readonly kind: "node"
  readonly value: TemplateNode
  readonly within: Within
}

export type Part =
  | (PartPlace & { readonly kind: "section"; readonly value: Section })
  | (PartPlace & { readonly kind: "master"; readonly value: MasterPage })
  | NodePart

export type Parts = ReadonlyMap<string, Part>

/** A node with a fixed place, rather than one after the other. */
export const isPlaced = (within: Within) => within === "master" || within === "positioned"

const nodeParts = (
  nodes: ReadonlyArray<TemplateNode>,
  parent: string,
  within: Within,
  depth: number,
  lists: ReadonlyArray<string>,
): ReadonlyArray<Part> =>
  nodes.flatMap((node, index) => [
    { kind: "node" as const, id: node.id, value: node, parent, within, index, depth, lists },
    ...(node.kind === "group"
      ? nodeParts(
          node.children,
          node.id,
          node.layout,
          depth + 1,
          node.repeat === undefined ? lists : [...lists, node.repeat],
        )
      : []),
  ])

/** Every part in the order the structure shows them. */
export const partsOf = (template: FormTemplate): Parts =>
  new Map(
    template.sections
      .flatMap((section, index): ReadonlyArray<Part> => [
        {
          kind: "section",
          id: section.id,
          value: section,
          parent: null,
          index,
          depth: 0,
          lists: [],
        },
        ...section.masters.flatMap((master, order): ReadonlyArray<Part> => [
          {
            kind: "master",
            id: master.id,
            value: master,
            parent: section.id,
            index: order,
            depth: 1,
            lists: [],
          },
          ...nodeParts(master.children, master.id, "master", 2, []),
        ]),
        ...nodeParts(section.children, section.id, "section", 1, []),
      ])
      .map((part) => [part.id, part]),
  )

export const isInside = (parts: Parts, id: string, container: string): boolean => {
  const parent = parts.get(id)?.parent ?? null

  return id === container || (parent !== null && isInside(parts, parent, container))
}

type EditNodes = (nodes: ReadonlyArray<TemplateNode>) => ReadonlyArray<TemplateNode>

/** Edits the children of one container, wherever it is. */
export const editChildren = (
  template: FormTemplate,
  container: string,
  edit: EditNodes,
): FormTemplate => {
  const within = (nodes: ReadonlyArray<TemplateNode>): ReadonlyArray<TemplateNode> =>
    nodes.map((node) => {
      if (node.kind !== "group") return node

      return {
        ...node,
        children: node.id === container ? edit(node.children) : within(node.children),
      }
    })

  const owned = <Owner extends Section | MasterPage>(owner: Owner): Owner => ({
    ...owner,
    children: owner.id === container ? edit(owner.children) : within(owner.children),
  })

  return {
    ...template,
    sections: template.sections.map((section) => ({
      ...owned(section),
      masters: section.masters.map(owned),
    })),
  }
}

/** Gives every node to a function, a group before its children. */
export const mapNodes = (
  template: FormTemplate,
  change: (node: TemplateNode) => TemplateNode,
): FormTemplate => {
  const mapped = (nodes: ReadonlyArray<TemplateNode>): ReadonlyArray<TemplateNode> =>
    nodes.map((node) => {
      const next = change(node)

      return next.kind === "group" ? { ...next, children: mapped(next.children) } : next
    })

  return {
    ...template,
    sections: template.sections.map((section) => ({
      ...section,
      masters: section.masters.map((master) => ({ ...master, children: mapped(master.children) })),
      children: mapped(section.children),
    })),
  }
}

export const replaceNode = (template: FormTemplate, node: TemplateNode): FormTemplate =>
  mapNodes(template, (one) => (one.id === node.id ? node : one))

export const replaceSection = (template: FormTemplate, section: Section): FormTemplate => ({
  ...template,
  sections: template.sections.map((one) => (one.id === section.id ? section : one)),
})

export const replaceMaster = (template: FormTemplate, master: MasterPage): FormTemplate => ({
  ...template,
  sections: template.sections.map((section) => ({
    ...section,
    masters: section.masters.map((one) => (one.id === master.id ? master : one)),
  })),
})

/** Every id in use, of columns too. */
export const idsOf = (template: FormTemplate) =>
  new Set(
    [...partsOf(template).values()].flatMap((part) =>
      part.kind === "node" && part.value.kind === "table"
        ? [part.id, ...part.value.columns.map((column) => column.id)]
        : [part.id],
    ),
  )

const widthOf = (node: TemplateNode) =>
  node.kind === "image" || node.kind === "barcode" ? node.wide : 60

/** An ellipse fills its frame, so it needs one. */
const heightOf = (node: TemplateNode) => (node.kind === "ellipse" ? { height: 20 } : undefined)

export interface Point {
  readonly x: number
  readonly y: number
}

/** The same node with the kind of place its container gives. */
export const fitNode = (node: TemplateNode, within: Within, point?: Point): TemplateNode => {
  const { at, width, breakBefore, ...rest } = node

  if (isPlaced(within)) {
    const place: Placement = at ?? { x: 10, y: 10, width: widthOf(node), ...heightOf(node) }

    return { ...rest, at: { ...place, ...point } }
  }

  return {
    ...rest,
    ...(width === undefined || within !== "row" ? undefined : { width }),
    ...(breakBefore === undefined ? undefined : { breakBefore }),
  }
}

/** A page break needs a flow, and an ellipse a fixed place to fill. */
export const canStand = (node: TemplateNode, within: Within) => {
  if (node.kind === "page_break") return within === "section" || within === "flow"

  return node.kind !== "ellipse" || isPlaced(within)
}

/** Where new nodes go: into a container, before the child with this index. */
export interface Spot {
  readonly container: string
  readonly index: number
  readonly point?: Point
}

export const withinOf = (parts: Parts, container: string): Within | undefined => {
  const part = parts.get(container)

  if (part?.kind !== "node") return part?.kind

  return part.value.kind === "group" ? part.value.layout : undefined
}

export const insertNodes = (
  template: FormTemplate,
  spot: Spot,
  nodes: ReadonlyArray<TemplateNode>,
): FormTemplate => {
  const within = withinOf(partsOf(template), spot.container)

  if (within === undefined) return template

  const fitted = nodes.flatMap((node) =>
    canStand(node, within) ? [fitNode(node, within, spot.point)] : [],
  )

  return editChildren(template, spot.container, (children) => [
    ...children.slice(0, spot.index),
    ...fitted,
    ...children.slice(spot.index),
  ])
}

/** Takes parts away. The last section stays: a template without a page prints nothing. */
export const removeParts = (template: FormTemplate, ids: ReadonlySet<string>): FormTemplate => {
  const kept = (nodes: ReadonlyArray<TemplateNode>): ReadonlyArray<TemplateNode> =>
    nodes.flatMap((node) => {
      if (ids.has(node.id)) return []

      return [node.kind === "group" ? { ...node, children: kept(node.children) } : node]
    })

  const sections = template.sections.filter((section) => !ids.has(section.id))

  return {
    ...template,
    sections: (sections.length === 0 ? template.sections.slice(0, 1) : sections).map((section) => ({
      ...section,
      masters: section.masters.flatMap((master) =>
        ids.has(master.id) ? [] : [{ ...master, children: kept(master.children) }],
      ),
      children: kept(section.children),
    })),
  }
}

/** Moves a node to another spot. A group cannot go into itself. */
export const moveNode = (template: FormTemplate, id: string, spot: Spot): FormTemplate => {
  const parts = partsOf(template)
  const part = parts.get(id)

  if (part?.kind !== "node" || isInside(parts, spot.container, id)) return template

  const within = withinOf(parts, spot.container)

  if (within === undefined || !canStand(part.value, within)) return template
  const passed = part.parent === spot.container && part.index < spot.index ? 1 : 0

  return insertNodes(
    removeParts(template, new Set([id])),
    { ...spot, index: spot.index - passed },
    [part.value],
  )
}
