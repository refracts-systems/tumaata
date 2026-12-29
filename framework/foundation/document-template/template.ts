import * as Schema from "effect/Schema"

/**
 * A form template (ADR-0235): what a document looks like, as data. It holds no script, formula,
 * HTML, or CSS. It names fields its document type released, and the engine lays it out.
 */

const bounded = (minimum: number, maximum: number) =>
  Schema.Finite.check(Schema.isBetween({ minimum, maximum }))

const Name = Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(60))

/** Lengths are millimetres. No page is larger than A3 is long. */
const Length = bounded(0, 420).annotate({ description: "Millimetres" })
const Position = bounded(-420, 420).annotate({ description: "Millimetres" })

/** The color of the company that prints the document (ADR-0271). */
export const accentColor = "accent"

export const SolidColor = Schema.String.check(Schema.isPattern(/^#[0-9a-f]{6}$/))

export const Color = Schema.String.check(Schema.isPattern(/^(#[0-9a-f]{6}|accent)$/)).annotate({
  description: "A color such as #1d1d1b, or accent for the color of the company",
})

export const NodeId = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,39}$/))

/** A field by its released names, such as `supplier.name`; inside a list, a field of its item. */
export const FieldPath = Schema.String.check(
  Schema.isPattern(/^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*){0,5}$/),
).annotate({
  description:
    "A field the document type released, such as supplier.name; inside a list, a field of its item",
})

/** Fixed words in Indonesian, and in English when the template prints in both languages. */
export const LocalizedText = Schema.Struct({
  id: Schema.String.check(Schema.isMaxLength(4000)),
  en: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4000))),
})

export type LocalizedText = typeof LocalizedText.Type

export const FieldFormat = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("text"), upper: Schema.optionalKey(Schema.Boolean) }),
  Schema.Struct({ kind: Schema.Literal("number") }),
  Schema.Struct({
    kind: Schema.Literal("money"),
    currency: Schema.Literals(["none", "symbol", "code"]),
    /** Without decimals, an amount that has any still prints them: it is never misstated. */
    decimals: Schema.Literals([0, 2]),
  }),
  /** An amount in words, in the language of the document. */
  Schema.Struct({ kind: Schema.Literal("words") }),
  Schema.Struct({
    kind: Schema.Literal("date"),
    style: Schema.Literals(["short", "medium", "long"]),
  }),
])

export type FieldFormat = typeof FieldFormat.Type

export const TextStyle = Schema.Struct({
  font: Schema.Literals(["sans", "serif", "mono"]),
  /** Points. */
  size: bounded(4, 96),
  bold: Schema.Boolean,
  italic: Schema.Boolean,
  color: Color,
  align: Schema.Literals(["start", "center", "end", "justify"]),
  /** The distance between baselines, in times the size. */
  lineHeight: bounded(1, 3),
  /** Extra points between letters. */
  tracking: bounded(-1, 10),
})

export type TextStyle = typeof TextStyle.Type

export const defaultTextStyle: TextStyle = {
  font: "sans",
  size: 9.5,
  bold: false,
  italic: false,
  color: "#111111",
  align: "start",
  lineHeight: 1.4,
  tracking: 0,
}

const TextStyleChange = Schema.Struct({
  font: Schema.optionalKey(TextStyle.fields.font),
  size: Schema.optionalKey(TextStyle.fields.size),
  bold: Schema.optionalKey(Schema.Boolean),
  italic: Schema.optionalKey(Schema.Boolean),
  color: Schema.optionalKey(Color),
  align: Schema.optionalKey(TextStyle.fields.align),
  lineHeight: Schema.optionalKey(TextStyle.fields.lineHeight),
  tracking: Schema.optionalKey(TextStyle.fields.tracking),
})

export type TextStyleChange = typeof TextStyleChange.Type

/** A named style of the template. Changing it changes every node that uses it. */
export const NamedStyle = Schema.Struct({ id: NodeId, name: Name, text: TextStyleChange })

const RunLook = {
  bold: Schema.optionalKey(Schema.Boolean),
  italic: Schema.optionalKey(Schema.Boolean),
  underline: Schema.optionalKey(Schema.Boolean),
  color: Schema.optionalKey(Color),
}

/** One stretch of a text: fixed words, a field, or a page number. */
export const Run = Schema.Union([
  Schema.Struct({ text: LocalizedText, ...RunLook }),
  Schema.Struct({ field: FieldPath, format: Schema.optionalKey(FieldFormat), ...RunLook }),
  Schema.Struct({ page: Schema.Literals(["number", "total"]), ...RunLook }),
])

export type Run = typeof Run.Type

const Runs = Schema.Array(Run).check(Schema.isMaxLength(60))

export const conditionTests = [
  "present",
  "empty",
  "equals",
  "not_equals",
  "above",
  "below",
] as const

/** Up to four comparisons of a field with a fixed value. It is a filter, not a language. */
export const Condition = Schema.Struct({
  match: Schema.Literals(["all", "any"]),
  tests: Schema.Array(
    Schema.Struct({
      field: FieldPath,
      is: Schema.Literals(conditionTests),
      value: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(4)),
})

export type Condition = typeof Condition.Type

export const Stroke = Schema.Struct({
  /** Points. */
  width: bounded(0.1, 12),
  color: Color,
  dash: Schema.Literals(["solid", "dashed", "dotted"]),
})

export type Stroke = typeof Stroke.Type

export const Box = Schema.Struct({
  fill: Schema.optionalKey(Color),
  border: Schema.optionalKey(
    Schema.Struct({
      top: Schema.optionalKey(Stroke),
      right: Schema.optionalKey(Stroke),
      bottom: Schema.optionalKey(Stroke),
      left: Schema.optionalKey(Stroke),
    }),
  ),
  radius: Schema.optionalKey(Length),
  padding: Schema.optionalKey(
    Schema.Struct({ top: Length, right: Length, bottom: Length, left: Length }),
  ),
})

export type Box = typeof Box.Type

/** Where a node stands inside a positioned group or on a master page. */
export const Placement = Schema.Struct({
  x: Position,
  y: Position,
  width: bounded(0.1, 420),
  /** Without a height the node grows with its content. */
  height: Schema.optionalKey(bounded(0, 420)),
  /** Degrees, clockwise. */
  rotate: Schema.optionalKey(bounded(-360, 360)),
  vertical: Schema.optionalKey(Schema.Literals(["top", "middle", "bottom"])),
})

export type Placement = typeof Placement.Type

export const ColumnWidth = Schema.Union([
  Schema.Struct({ unit: Schema.Literal("mm"), value: bounded(1, 420) }),
  Schema.Struct({ unit: Schema.Literal("share"), value: bounded(0.1, 100) }),
  Schema.Struct({ unit: Schema.Literal("content") }),
])

export type ColumnWidth = typeof ColumnWidth.Type

const Common = {
  id: NodeId,
  name: Schema.optionalKey(Name),
  /** Kept in the template and never printed. */
  hidden: Schema.optionalKey(Schema.Boolean),
  when: Schema.optionalKey(Condition),
  style: Schema.optionalKey(NodeId),
  text: Schema.optionalKey(TextStyleChange),
  box: Schema.optionalKey(Box),
  /** In a positioned group or on a master page. */
  at: Schema.optionalKey(Placement),
  /** In a row. */
  width: Schema.optionalKey(ColumnWidth),
  above: Schema.optionalKey(Length),
  below: Schema.optionalKey(Length),
  /** Moves to the next page rather than break. */
  keep: Schema.optionalKey(Schema.Boolean),
  keepWithNext: Schema.optionalKey(Schema.Boolean),
  breakBefore: Schema.optionalKey(Schema.Boolean),
}

const Align = Schema.Literals(["start", "center", "end"])

export const TextNode = Schema.Struct({ ...Common, kind: Schema.Literal("text"), runs: Runs })

export const FieldNode = Schema.Struct({
  ...Common,
  kind: Schema.Literal("field"),
  label: LocalizedText,
  labelAt: Schema.Literals(["start", "top", "none"]),
  labelWidth: Schema.optionalKey(Length),
  labelText: Schema.optionalKey(TextStyleChange),
  field: FieldPath,
  format: Schema.optionalKey(FieldFormat),
})

export const ImageNode = Schema.Struct({
  ...Common,
  kind: Schema.Literal("image"),
  /** The SHA-256 of an image the tenant uploaded; without it the place stays empty. */
  image: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}\.(png|jpg)$/))),
  wide: bounded(1, 420),
  high: bounded(1, 420),
  fit: Schema.Literals(["contain", "cover", "stretch"]),
  align: Schema.optionalKey(Align),
  /** Read aloud instead of the image. */
  alt: LocalizedText,
})

export const symbologies = [
  "qr",
  "datamatrix",
  "code128",
  "code39",
  "ean13",
  "ean8",
  "itf",
] as const

export const BarcodeNode = Schema.Struct({
  ...Common,
  kind: Schema.Literal("barcode"),
  symbology: Schema.Literals(symbologies),
  field: FieldPath,
  wide: bounded(5, 420),
  high: bounded(5, 420),
  align: Schema.optionalKey(Align),
  caption: Schema.optionalKey(Schema.Boolean),
})

export const LineNode = Schema.Struct({
  ...Common,
  kind: Schema.Literal("line"),
  stroke: Stroke,
  vertical: Schema.optionalKey(Schema.Boolean),
})

export const EllipseNode = Schema.Struct({
  ...Common,
  kind: Schema.Literal("ellipse"),
  stroke: Schema.optionalKey(Stroke),
  fill: Schema.optionalKey(Color),
})

export const SpaceNode = Schema.Struct({
  ...Common,
  kind: Schema.Literal("space"),
  high: Length,
})

export const PageBreakNode = Schema.Struct({ ...Common, kind: Schema.Literal("page_break") })

export const SignatureNode = Schema.Struct({
  ...Common,
  kind: Schema.Literal("signature"),
  role: Runs,
  signer: Runs,
  space: Length,
})

export const TableColumn = Schema.Struct({
  id: NodeId,
  header: LocalizedText,
  width: ColumnWidth,
  runs: Runs,
  text: Schema.optionalKey(TextStyleChange),
  when: Schema.optionalKey(Condition),
})

export type TableColumn = typeof TableColumn.Type

export const TableNode = Schema.Struct({
  ...Common,
  kind: Schema.Literal("table"),
  list: FieldPath,
  columns: Schema.Array(TableColumn).check(Schema.isMinLength(1), Schema.isMaxLength(20)),
  header: Schema.optionalKey(
    Schema.Struct({
      repeat: Schema.Boolean,
      box: Schema.optionalKey(Box),
      text: Schema.optionalKey(TextStyleChange),
    }),
  ),
  /** A second line under each row, such as a note, across all columns. */
  note: Schema.optionalKey(Runs),
  lines: Schema.Struct({ kind: Schema.Literals(["none", "rows", "all"]), stroke: Stroke }),
  stripe: Schema.optionalKey(Color),
  padding: Schema.Struct({ x: Length, y: Length }),
  /** Lets one row break across pages. */
  splitRows: Schema.optionalKey(Schema.Boolean),
  /** Consecutive rows with the same value stand under one heading. */
  group: Schema.optionalKey(
    Schema.Struct({
      field: FieldPath,
      runs: Runs,
      subtotal: Schema.optionalKey(Schema.Struct({ label: LocalizedText, field: FieldPath })),
    }),
  ),
  totals: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        label: LocalizedText,
        field: FieldPath,
        format: Schema.optionalKey(FieldFormat),
        when: Schema.optionalKey(Condition),
      }),
    ).check(Schema.isMaxLength(12)),
  ),
  /** What the rows add up to so far, at the foot of a page and the head of the next. */
  carry: Schema.optionalKey(
    Schema.Struct({ field: FieldPath, forward: LocalizedText, brought: LocalizedText }),
  ),
  empty: Schema.optionalKey(LocalizedText),
})

const GroupBase = Schema.Struct({
  ...Common,
  kind: Schema.Literal("group"),
  layout: Schema.Literals(["flow", "row", "columns", "positioned"]),
  /** Between children; between columns or cells for `columns` and `row`. */
  gap: Schema.optionalKey(Length),
  columns: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 4 }))),
  /** The height of a positioned group. */
  high: Schema.optionalKey(Length),
  /** Prints once for each item of a list; its children read the item. */
  repeat: Schema.optionalKey(FieldPath),
})

type LeafNode =
  | typeof TextNode.Type
  | typeof FieldNode.Type
  | typeof ImageNode.Type
  | typeof BarcodeNode.Type
  | typeof LineNode.Type
  | typeof EllipseNode.Type
  | typeof SpaceNode.Type
  | typeof PageBreakNode.Type
  | typeof SignatureNode.Type
  | typeof TableNode.Type

export type GroupNode = typeof GroupBase.Type & { readonly children: ReadonlyArray<TemplateNode> }

export type TemplateNode = LeafNode | GroupNode

const Children = Schema.Array(Schema.suspend((): Schema.Codec<TemplateNode> => TemplateNode)).check(
  Schema.isMaxLength(200),
)

export const TemplateNode: Schema.Codec<TemplateNode> = Schema.Union([
  TextNode,
  FieldNode,
  ImageNode,
  BarcodeNode,
  LineNode,
  EllipseNode,
  SpaceNode,
  PageBreakNode,
  SignatureNode,
  TableNode,
  Schema.Struct({ ...GroupBase.fields, children: Children }),
])

export const paperSizes = {
  A3: [297, 420],
  A4: [210, 297],
  A5: [148, 210],
  Letter: [215.9, 279.4],
  Legal: [215.9, 355.6],
  /** 9.5 by 11 inches, with a tear-off margin on both sides. */
  Continuous: [241.3, 279.4],
  /** Receipt rolls grow with their content. */
  Roll80: [80, null],
  Roll58: [58, null],
} as const satisfies Record<string, readonly [number, number | null]>

export type PaperName = keyof typeof paperSizes

export const Paper = Schema.Struct({
  size: Schema.Literals([
    "A3",
    "A4",
    "A5",
    "Letter",
    "Legal",
    "Continuous",
    "Roll80",
    "Roll58",
  ] satisfies ReadonlyArray<PaperName>),
  landscape: Schema.optionalKey(Schema.Boolean),
  margin: Schema.Struct({ top: Length, right: Length, bottom: Length, left: Length }),
  /** Lets the first page of the section start lower, below a letterhead only it has. */
  firstTop: Schema.optionalKey(Length),
})

export const masterPages = ["all", "first", "rest", "odd", "even", "last", "not_last"] as const

/** What stands at a fixed place on some pages of a section: a letterhead, a page number. */
export const MasterPage = Schema.Struct({
  id: NodeId,
  name: Name,
  on: Schema.Literals(masterPages),
  children: Children,
})

export type MasterPage = typeof MasterPage.Type

/** Pages of one size. Each section starts on a new page. */
export const Section = Schema.Struct({
  id: NodeId,
  name: Name,
  paper: Paper,
  gap: Schema.optionalKey(Length),
  when: Schema.optionalKey(Condition),
  masters: Schema.Array(MasterPage).check(Schema.isMaxLength(8)),
  children: Children,
})

export type Section = typeof Section.Type

export const FormTemplate = Schema.Struct({
  format: Schema.Literal(1),
  /** The document type and the version of its released fields. */
  contract: Schema.Struct({
    type: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/)),
    version: Schema.Int.check(Schema.isGreaterThan(0)),
  }),
  /** `party` is the document language of the other party, or Indonesian. */
  language: Schema.Literals(["id", "en", "party"]),
  text: Schema.optionalKey(TextStyleChange),
  /** What `accent` prints as while the company has no color of its own. */
  accent: Schema.optionalKey(SolidColor),
  styles: Schema.Array(NamedStyle).check(Schema.isMaxLength(40)),
  sections: Schema.Array(Section).check(Schema.isMinLength(1), Schema.isMaxLength(10)),
})

export type FormTemplate = typeof FormTemplate.Type

/** The children a node contains, or none. */
export const childrenOf = (node: TemplateNode): ReadonlyArray<TemplateNode> =>
  node.kind === "group" ? node.children : []

/** The size of a section's page in millimetres, turned when it is landscape. */
export const paperOf = (paper: Section["paper"]) => {
  const [short, long] = paperSizes[paper.size]

  return paper.landscape === true && long !== null
    ? { width: long, height: short }
    : { width: short, height: long }
}
