import {
  childrenOf,
  type DocumentContract,
  type DocumentField,
  type FieldScope,
  fieldAt,
  type FormTemplate,
  type GroupNode,
  type LocalizedText,
  type MasterPage,
  type Placement,
  type Section,
  type TableNode,
  type TemplateNode,
} from "../../../../../framework/foundation/document-template/mod.ts"

/**
 * The template as the designer edits it: pure functions from one template to the next. A part is a
 * section, a master page, or a node; its id is unique in the template.
 */

export type NodeKind = TemplateNode["kind"]

export type NodeOf<Kind extends NodeKind> = Extract<TemplateNode, { readonly kind: Kind }>

export type Table = typeof TableNode.Type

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

export interface Rect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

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

/** The section a part stands in. */
export const sectionOf = (parts: Parts, id: string): string | undefined => {
  const part = parts.get(id)

  return part === undefined || part.parent === null ? part?.id : sectionOf(parts, part.parent)
}

export const isInside = (parts: Parts, id: string, container: string): boolean => {
  const parent = parts.get(id)?.parent ?? null

  return id === container || (parent !== null && isInside(parts, parent, container))
}

/** Sets an optional property, or takes it away: a template never holds `undefined`. */
export const put = <T extends object, K extends keyof T>(
  target: T,
  key: K,
  value: T[K] | undefined,
): T => {
  const next = new Map(Object.entries(target))

  if (value === undefined) next.delete(String(key))
  else next.set(String(key), value)

  // SAFETY: the entries are those of `target`, with one of its own keys set or an optional one gone.
  return Object.fromEntries(next) as T
}

type EditNodes = (nodes: ReadonlyArray<TemplateNode>) => ReadonlyArray<TemplateNode>

/** Edits the children of one container, wherever it is. */
const editChildren = (template: FormTemplate, container: string, edit: EditNodes): FormTemplate => {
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

/** Puts the children of one container in another order. */
export const withOrder = editChildren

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
const idsOf = (template: FormTemplate) =>
  new Set(
    [...partsOf(template).values()].flatMap((part) =>
      part.kind === "node" && part.value.kind === "table"
        ? [part.id, ...part.value.columns.map((column) => column.id)]
        : [part.id],
    ),
  )

const freeId = (taken: Set<string>, prefix: string) => {
  let count = 1

  while (taken.has(`${prefix}-${count}`)) count += 1
  const id = `${prefix}-${count}`
  taken.add(id)

  return id
}

export const newId = (template: FormTemplate, prefix: string) => freeId(idsOf(template), prefix)

/** The name of an id without its number, so a copy of `text-2` becomes `text-3`. */
const stem = (id: string) => id.replace(/-\d+$/, "").slice(0, 30)

const renamed = (node: TemplateNode, taken: Set<string>): TemplateNode => {
  const id = freeId(taken, stem(node.id))

  if (node.kind === "group") {
    return { ...node, id, children: node.children.map((child) => renamed(child, taken)) }
  }

  if (node.kind === "table") {
    const columns = node.columns.map((column) => ({
      ...column,
      id: freeId(taken, stem(column.id)),
    }))

    return { ...node, id, columns }
  }

  return { ...node, id }
}

/** Copies that can stand beside the originals. */
export const copiesOf = (template: FormTemplate, nodes: ReadonlyArray<TemplateNode>) => {
  const taken = idsOf(template)

  return nodes.map((node) => renamed(node, taken))
}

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

const childCount = (part: Part) =>
  part.kind === "node" ? childrenOf(part.value).length : part.value.children.length

/** Where an insertion without a drop goes: into the chosen container, or after the chosen node. */
export const spotAfter = (
  template: FormTemplate,
  parts: Parts,
  selected: string | undefined,
): Spot => {
  const part = selected === undefined ? undefined : parts.get(selected)

  if (part === undefined) {
    const last = template.sections.at(-1)!

    return { container: last.id, index: last.children.length }
  }

  if (part.kind !== "node" || part.value.kind === "group") {
    return { container: part.id, index: childCount(part) }
  }

  return { container: part.parent!, index: part.index + 1 }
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

const swapped = <A extends { readonly id: string }>(
  items: ReadonlyArray<A>,
  id: string,
  by: number,
) => {
  const from = items.findIndex((item) => item.id === id)
  const to = from + by

  if (from === -1 || to < 0 || to >= items.length) return items
  const next = items.filter((item) => item.id !== id)
  next.splice(to, 0, items[from]!)

  return next
}

/** Moves a part one place among its siblings. */
export const shiftPart = (template: FormTemplate, id: string, by: -1 | 1): FormTemplate => {
  const part = partsOf(template).get(id)

  if (part === undefined) return template

  if (part.kind === "node") {
    return editChildren(template, part.parent!, (nodes) => swapped(nodes, id, by))
  }

  if (part.kind === "section") return { ...template, sections: swapped(template.sections, id, by) }

  return {
    ...template,
    sections: template.sections.map((section) => ({
      ...section,
      masters: swapped(section.masters, id, by),
    })),
  }
}

/** The chosen nodes, when they stand in one container: only then can one command arrange them. */
export const siblings = (parts: Parts, ids: ReadonlyArray<string>): ReadonlyArray<NodePart> => {
  const chosen = ids.flatMap((id) => {
    const part = parts.get(id)

    return part?.kind === "node" ? [part] : []
  })

  return chosen.length === ids.length && chosen.every((part) => part.parent === chosen[0]!.parent)
    ? chosen.toSorted((left, right) => left.index - right.index)
    : []
}

const round = (value: number) => Math.round(value * 100) / 100

/** Moves nodes with a fixed place by a distance in millimetres. */
export const nudge = (
  template: FormTemplate,
  ids: ReadonlyArray<string>,
  by: (id: string) => Point,
): FormTemplate => {
  const parts = partsOf(template)

  return ids.reduce((next, id) => {
    const part = parts.get(id)

    if (part?.kind !== "node" || part.value.at === undefined) return next
    const { x, y } = by(id)
    const at = { ...part.value.at, x: round(part.value.at.x + x), y: round(part.value.at.y + y) }

    return replaceNode(next, { ...part.value, at })
  }, template)
}

/** Puts a node at a place. A positioned group has a height of its own, which goes along. */
export const placedAt = (node: TemplateNode, at: Placement): TemplateNode =>
  node.kind === "group" && node.layout === "positioned" && at.height !== undefined
    ? { ...node, at, high: Math.max(1, at.height) }
    : { ...node, at }

const boundsOf = (rects: ReadonlyArray<Rect>): Rect => {
  const x = Math.min(...rects.map((rect) => rect.x))
  const y = Math.min(...rects.map((rect) => rect.y))

  return {
    x,
    y,
    width: Math.max(...rects.map((rect) => rect.x + rect.width)) - x,
    height: Math.max(...rects.map((rect) => rect.y + rect.height)) - y,
  }
}

/** Puts siblings into one group: at a fixed place when they had one, one after the other if not. */
export const groupNodes = (
  template: FormTemplate,
  ids: ReadonlyArray<string>,
  rects: ReadonlyMap<string, Rect>,
): { readonly template: FormTemplate; readonly group: string } | undefined => {
  const chosen = siblings(partsOf(template), ids)
  const first = chosen[0]

  if (first === undefined) return undefined
  const id = newId(template, "group")
  const nodes = chosen.map((part) => part.value)
  const known = ids.flatMap((one) => rects.get(one) ?? [])
  const placed = isPlaced(first.within) && known.length === ids.length

  const group = placed ? placedGroup(id, nodes, rects) : flowGroup(id, nodes)

  return {
    template: insertNodes(
      removeParts(template, new Set(ids)),
      { container: first.parent!, index: first.index },
      [group],
    ),
    group: id,
  }
}

const flowGroup = (id: string, nodes: ReadonlyArray<TemplateNode>): GroupNode => ({
  id,
  kind: "group",
  layout: "flow",
  gap: 2,
  children: nodes.map((node) => fitNode(node, "flow")),
})

const placedGroup = (
  id: string,
  nodes: ReadonlyArray<TemplateNode>,
  rects: ReadonlyMap<string, Rect>,
): GroupNode => {
  const places = nodes.flatMap((node) => {
    const rect = rects.get(node.id)

    return node.at === undefined || rect === undefined
      ? []
      : [{ x: node.at.x, y: node.at.y, width: node.at.width, height: rect.height }]
  })

  const bounds = boundsOf(places)

  return {
    id,
    kind: "group",
    layout: "positioned",
    high: round(bounds.height),
    at: { x: bounds.x, y: bounds.y, width: round(bounds.width) },
    children: nodes.map((node) =>
      node.at === undefined
        ? node
        : {
            ...node,
            at: { ...node.at, x: round(node.at.x - bounds.x), y: round(node.at.y - bounds.y) },
          },
    ),
  }
}

/** Puts the children of a group in its place. */
export const ungroup = (template: FormTemplate, id: string): FormTemplate => {
  const part = partsOf(template).get(id)

  if (part?.kind !== "node" || part.value.kind !== "group") return template
  const { at, children, layout } = part.value
  const offset = layout === "positioned" ? at : undefined

  const freed = children.map((child) =>
    offset === undefined || child.at === undefined
      ? child
      : { ...child, at: { ...child.at, x: child.at.x + offset.x, y: child.at.y + offset.y } },
  )

  return insertNodes(
    removeParts(template, new Set([id])),
    { container: part.parent!, index: part.index },
    freed,
  )
}

/** Changes how a group arranges its children, and gives each the kind of place that needs. */
export const arrangeGroup = (
  template: FormTemplate,
  id: string,
  layout: GroupNode["layout"],
  rects: ReadonlyMap<string, Rect>,
): FormTemplate => {
  const part = partsOf(template).get(id)

  if (part?.kind !== "node" || part.value.kind !== "group") return template
  const group = part.value

  if (layout !== "positioned") {
    return replaceNode(template, {
      ...put(group, "high", undefined),
      layout,
      children: group.children.map((child) => fitNode(child, layout)),
    })
  }

  const area = rects.get(id)

  const children = group.children.map((child, index) => {
    const rect = rects.get(child.id)

    // Each child stays where it stands now.
    if (area === undefined || rect === undefined) {
      return fitNode(child, layout, { x: 0, y: index * 8 })
    }

    return {
      ...fitNode(child, layout),
      at: {
        x: round(rect.x - area.x),
        y: round(rect.y - area.y),
        width: round(Math.max(1, rect.width)),
      },
    }
  })

  return replaceNode(template, {
    ...group,
    layout,
    high: round(Math.max(10, area?.height ?? 30)),
    children,
  })
}

export const alignments = [
  "left",
  "center",
  "right",
  "top",
  "middle",
  "bottom",
  "spread_x",
  "spread_y",
] as const

export type Alignment = (typeof alignments)[number]

type Edge = Exclude<Alignment, "spread_x" | "spread_y">

const edgeShift: Record<Edge, (rect: Rect, bounds: Rect) => Point> = {
  left: (rect, bounds) => ({ x: bounds.x - rect.x, y: 0 }),
  center: (rect, bounds) => ({
    x: bounds.x + bounds.width / 2 - (rect.x + rect.width / 2),
    y: 0,
  }),
  right: (rect, bounds) => ({ x: bounds.x + bounds.width - (rect.x + rect.width), y: 0 }),
  top: (rect, bounds) => ({ x: 0, y: bounds.y - rect.y }),
  middle: (rect, bounds) => ({
    x: 0,
    y: bounds.y + bounds.height / 2 - (rect.y + rect.height / 2),
  }),
  bottom: (rect, bounds) => ({ x: 0, y: bounds.y + bounds.height - (rect.y + rect.height) }),
}

/** The same distance between each node and the next, with the outer two where they are. */
const spreadShifts = (
  rects: ReadonlyArray<readonly [string, Rect]>,
  start: "x" | "y",
  size: "width" | "height",
): ReadonlyMap<string, Point> => {
  const ordered = rects.toSorted(([, left], [, right]) => left[start] - right[start])
  const bounds = boundsOf(rects.map(([, rect]) => rect))
  const filled = rects.reduce((sum, [, rect]) => sum + rect[size], 0)
  const gap = (bounds[size] - filled) / Math.max(1, rects.length - 1)
  let next = bounds[start]

  return new Map(
    ordered.map(([id, rect]) => {
      const by = next - rect[start]
      next += rect[size] + gap

      return [id, start === "x" ? { x: by, y: 0 } : { x: 0, y: by }]
    }),
  )
}

export const alignNodes = (
  template: FormTemplate,
  ids: ReadonlyArray<string>,
  alignment: Alignment,
  rects: ReadonlyMap<string, Rect>,
): FormTemplate => {
  const known = ids.flatMap((id) => {
    const rect = rects.get(id)

    return rect === undefined ? [] : [[id, rect] as const]
  })

  if (known.length < 2 || known.length !== ids.length) return template

  if (alignment === "spread_x" || alignment === "spread_y") {
    const shifts =
      alignment === "spread_x"
        ? spreadShifts(known, "x", "width")
        : spreadShifts(known, "y", "height")

    return nudge(template, ids, (id) => shifts.get(id) ?? { x: 0, y: 0 })
  }

  const bounds = boundsOf(known.map(([, rect]) => rect))

  return nudge(template, ids, (id) => edgeShift[alignment](rects.get(id)!, bounds))
}

/** The fields a part can name: those of the lists it repeats over, then those of the document. */
export const scopeOf = (contract: DocumentContract, lists: ReadonlyArray<string>): FieldScope => {
  let scope: FieldScope = [contract.fields]

  for (const list of lists) {
    const field = fieldAt(scope, list)

    if (field?.type === "list") scope = [field.fields].concat(scope)
  }

  return scope
}

/** The lists repeated over for a node put into a container. */
export const listsIn = (parts: Parts, container: string): ReadonlyArray<string> => {
  const part = parts.get(container)

  if (part?.kind !== "node" || part.value.kind !== "group") return part?.lists ?? []

  return part.value.repeat === undefined ? part.lists : [...part.lists, part.value.repeat]
}

/** The chosen nodes that stand inside no other chosen one: a copy of a group holds its children. */
export const outermost = (parts: Parts, ids: ReadonlyArray<string>): ReadonlyArray<NodePart> =>
  ids.flatMap((id) => {
    const part = parts.get(id)
    const inner = ids.some((other) => other !== id && isInside(parts, id, other))

    return part?.kind !== "node" || inner ? [] : [part]
  })

/** The part one or more rows further, in the order the structure shows. */
export const partBeside = (
  rows: ReadonlyArray<Part>,
  id: string | undefined,
  by: number,
): Part | undefined => {
  const now = rows.findIndex((part) => part.id === id)

  return rows[Math.min(rows.length - 1, Math.max(0, now + by))]
}

export interface FieldChoice {
  readonly path: string
  readonly label: LocalizedText
  readonly field: DocumentField
}

const joined = (parent: LocalizedText | undefined, label: LocalizedText): LocalizedText =>
  parent === undefined
    ? label
    : {
        id: `${parent.id}: ${label.id}`,
        en: `${parent.en ?? parent.id}: ${label.en ?? label.id}`,
      }

const choicesIn = (
  fields: ReadonlyArray<DocumentField>,
  prefix: string,
  parent?: LocalizedText,
): ReadonlyArray<FieldChoice> =>
  fields.flatMap((field) => {
    const label = joined(parent, field.label)
    const path = `${prefix}${field.name}`

    return field.type === "group"
      ? choicesIn(field.fields, `${path}.`, label)
      : [{ path, label, field }]
  })

/** Every value and list a scope reaches. A name of an inner list hides the same name outside it. */
export const choicesOf = (scope: FieldScope): ReadonlyArray<FieldChoice> => {
  const hidden = new Set<string>()

  return scope.flatMap((fields) => {
    const visible = fields.filter((field) => !hidden.has(field.name))

    for (const field of fields) hidden.add(field.name)

    return choicesIn(visible, "")
  })
}

export const isValue = ({ field }: FieldChoice) => field.type !== "list" && field.type !== "group"
export const isList = ({ field }: FieldChoice) => field.type === "list"

export const isAmount = ({ field }: FieldChoice) =>
  field.type === "money" || field.type === "number"

/** How many columns a table can have. */
export const mostColumns = 20

/** The table with one more column, which prints the first value of its rows. */
export const withColumn = (
  template: FormTemplate,
  table: Table,
  rows: ReadonlyArray<FieldChoice>,
): Table | undefined => {
  const first = rows.find(isValue)

  if (first === undefined || table.columns.length >= mostColumns) return undefined

  return {
    ...table,
    columns: [
      ...table.columns,
      {
        id: newId(template, "column"),
        header: first.label,
        width: { unit: "content" },
        runs: [{ field: first.path }],
      },
    ],
  }
}
