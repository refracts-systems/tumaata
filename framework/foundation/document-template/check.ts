import {
  type DocumentContract,
  type DocumentField,
  fieldAt,
  type FieldScope,
} from "./data-contract.ts"
import { canFormat, compareDecimals } from "./format.ts"
import {
  childrenOf,
  type Condition,
  type FieldFormat,
  type FormTemplate,
  type MasterPage,
  type Run,
  type Section,
  type TemplateNode,
} from "./template.ts"

/** Why a template cannot be published, and which part of it says so. */
export interface TemplateProblem {
  readonly kind:
    /** It is no form at all: a value is missing or of another type. */
    | "malformed"
    | "contract"
    | "unknown_field"
    | "not_a_list"
    | "not_a_value"
    | "format"
    | "condition"
    | "duplicate_id"
    | "unknown_style"
    | "unknown_image"
    | "placement"
    | "too_deep"
    | "too_many_nodes"
    /** The columns of a simple form need more room than its paper has. */
    | "too_narrow"
    /** A word that does not stand out from what is behind it (ADR-0271). */
    | "too_pale"
    /** An amount, a quantity, a date, or a number to read exactly that is not black. */
    | "not_black"
  /** The node, column, section, or style. */
  readonly node: string
  readonly detail: string
}

export const maxTemplateNodes = 2000
const maxDepth = 12

type Test = Condition["tests"][number]

/** Whether a test has the value it compares with: a number when it asks for more or less. */
const isComparable = ({ is, value }: Test) => {
  if (is === "present" || is === "empty") return true

  if (is === "equals" || is === "not_equals") return value !== undefined

  return compareDecimals(value ?? "", "0") !== undefined
}

type Table = Extract<TemplateNode, { readonly kind: "table" }>

/** A subtotal or total stands beside its label, so it needs two columns. */
const lacksLabelColumn = (table: Table) =>
  table.columns.length < 2 && (table.totals ?? table.group?.subtotal) !== undefined

/**
 * Every reason a template cannot print documents of this type. An empty list means it can. Without
 * `images`, which names the images the tenant has, the images are not checked.
 */
export const checkTemplate = (
  contract: DocumentContract,
  template: FormTemplate,
  images?: ReadonlySet<string>,
): ReadonlyArray<TemplateProblem> => {
  const problems: TemplateProblem[] = []
  const seen = new Set<string>()
  const styles = new Set(template.styles.map((style) => style.id))
  let nodes = 0

  const report = (kind: TemplateProblem["kind"], node: string, detail: string) => {
    problems.push({ kind, node, detail })
  }

  const claim = (id: string) => {
    if (seen.has(id)) report("duplicate_id", id, id)
    seen.add(id)
  }

  const listFields = (
    scope: FieldScope,
    node: string,
    path: string,
  ): ReadonlyArray<DocumentField> => {
    const field = fieldAt(scope, path)

    if (field?.type === "list") return field.fields
    report(field === undefined ? "unknown_field" : "not_a_list", node, path)

    return []
  }

  const checkValue = (scope: FieldScope, node: string, path: string, format?: FieldFormat) => {
    const field = fieldAt(scope, path)

    if (field === undefined) return report("unknown_field", node, path)

    if (field.type === "group" || field.type === "list") return report("not_a_value", node, path)

    if (format !== undefined && !canFormat(field.type, format)) report("format", node, path)
  }

  const checkCondition = (scope: FieldScope, node: string, condition?: Condition) => {
    for (const test of condition?.tests ?? []) {
      checkValue(scope, node, test.field)

      if (!isComparable(test)) report("condition", node, test.field)
    }
  }

  const checkRuns = (scope: FieldScope, node: string, runs: ReadonlyArray<Run>) => {
    for (const run of runs) if ("field" in run) checkValue(scope, node, run.field, run.format)
  }

  const checkAmount = (scope: FieldScope, node: string, path: string) => {
    checkValue(scope, node, path)
    const type = fieldAt(scope, path)?.type

    if (type !== undefined && type !== "money" && type !== "number") report("format", node, path)
  }

  const checkColumns = (table: Table, scope: FieldScope, rows: FieldScope) => {
    for (const column of table.columns) {
      claim(column.id)
      checkCondition(scope, column.id, column.when)
      checkRuns(rows, column.id, column.runs)
    }

    if (lacksLabelColumn(table)) report("placement", table.id, "columns")
  }

  const checkRowGroup = (node: string, group: NonNullable<Table["group"]>, rows: FieldScope) => {
    checkValue(rows, node, group.field)
    checkRuns(rows, node, group.runs)

    if (group.subtotal !== undefined) checkAmount(rows, node, group.subtotal.field)
  }

  const checkTable = (table: Table, scope: FieldScope) => {
    const rows: FieldScope = [listFields(scope, table.id, table.list), ...scope]
    checkColumns(table, scope, rows)
    checkRuns(rows, table.id, table.note ?? [])

    for (const total of table.totals ?? []) {
      checkValue(scope, table.id, total.field, total.format)
      checkCondition(scope, table.id, total.when)
    }

    if (table.group !== undefined) checkRowGroup(table.id, table.group, rows)

    if (table.carry !== undefined) checkAmount(rows, table.id, table.carry.field)
  }

  /** What a node of each kind reads. A group reads what its children read. */
  const checkContent = (node: TemplateNode, scope: FieldScope) => {
    switch (node.kind) {
      case "text":
        return checkRuns(scope, node.id, node.runs)

      case "field":
        return checkValue(scope, node.id, node.field, node.format)

      case "barcode":
        return checkValue(scope, node.id, node.field)

      case "signature":
        return checkRuns(scope, node.id, [...node.role, ...node.signer])

      case "table":
        return checkTable(node, scope)

      case "image":
        return checkImage(node.id, node.image)
    }
  }

  const checkImage = (node: string, image: string | undefined) => {
    if (image !== undefined && images?.has(image) === false) report("unknown_image", node, image)
  }

  const checkPlacement = (node: TemplateNode, placed: boolean) => {
    // Only a positioned parent gives a node its place, and there it must have one.
    if (placed !== (node.at !== undefined)) report("placement", node.id, "at")

    if (placed && (node.kind === "page_break" || node.breakBefore === true)) {
      report("placement", node.id, "break")
    }
  }

  const checkNode = (node: TemplateNode, scope: FieldScope, placed: boolean, depth: number) => {
    nodes += 1
    claim(node.id)
    checkCondition(scope, node.id, node.when)

    if (node.style !== undefined && !styles.has(node.style)) {
      report("unknown_style", node.id, node.style)
    }

    checkPlacement(node, placed)

    if (depth > maxDepth) return report("too_deep", node.id, "")
    checkContent(node, scope)

    if (node.kind === "group") checkGroup(node, scope, depth)
  }

  const checkGroup = (
    group: Extract<TemplateNode, { readonly kind: "group" }>,
    scope: FieldScope,
    depth: number,
  ) => {
    const inner =
      group.repeat === undefined ? scope : [listFields(scope, group.id, group.repeat), ...scope]

    for (const child of childrenOf(group)) {
      checkNode(child, inner, group.layout === "positioned", depth + 1)
    }
  }

  const checkMaster = (master: MasterPage, scope: FieldScope) => {
    claim(master.id)

    for (const node of master.children) checkNode(node, scope, true, 1)
  }

  const checkSection = (section: Section, scope: FieldScope) => {
    claim(section.id)
    checkCondition(scope, section.id, section.when)

    for (const master of section.masters) checkMaster(master, scope)

    for (const node of section.children) checkNode(node, scope, false, 1)
  }

  if (template.contract.type !== contract.type || template.contract.version !== contract.version) {
    report("contract", "", `${template.contract.type}@${template.contract.version}`)
  }

  if (template.language === "party" && contract.language === undefined) {
    report("unknown_field", "", "language")
  }

  for (const section of template.sections) checkSection(section, [contract.fields])

  if (nodes > maxTemplateNodes) report("too_many_nodes", "", String(nodes))

  return problems
}
