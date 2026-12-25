import * as Schema from "effect/Schema"

import type { DocumentContract } from "./data-contract.ts"
import {
  FieldPath,
  FormTemplate,
  ImageNode,
  LocalizedText,
  paperOf,
  TextStyle,
} from "./template.ts"

/**
 * A simple form (ADR-0237): closed settings of the frame its document type's owner released. It has no
 * free position. An advanced form is a form template, and starts from what a simple form builds.
 */

/** Where the owner of a document type puts its fields. A `spare` one does not print at first. */
export const FormFrame = Schema.Struct({
  title: LocalizedText,
  language: FormTemplate.fields.language,
  /** The text field with the name of whoever sends the document. */
  sender: FieldPath,
  receiver: Schema.Struct({ label: LocalizedText, name: FieldPath, address: FieldPath }),
  facts: Schema.Array(
    Schema.Struct({ field: FieldPath, spare: Schema.optionalKey(Schema.Literal(true)) }),
  ),
  lines: Schema.Struct({
    list: FieldPath,
    /** A text printed under each line that has one. */
    note: Schema.optionalKey(FieldPath),
    /** The amount carried from page to page. */
    carry: FieldPath,
    columns: Schema.Array(
      Schema.Struct({
        field: FieldPath,
        /** Millimetres, or null for the column that takes what is left. */
        width: Schema.NullOr(Schema.Finite),
        spare: Schema.optionalKey(Schema.Literal(true)),
      }),
    ),
  }),
  totals: Schema.Array(FieldPath),
  /** The amount written in words. */
  inWords: FieldPath,
  signatures: Schema.Array(
    Schema.Struct({ role: LocalizedText, party: Schema.Literals(["sender", "receiver"]) }),
  ),
})

export type FormFrame = typeof FormFrame.Type

const between = (minimum: number, maximum: number) =>
  Schema.Finite.check(Schema.isBetween({ minimum, maximum }))

const words = (longest: number) =>
  Schema.Struct({
    id: Schema.String.check(Schema.isMaxLength(longest)),
    en: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(longest))),
  })

/** Dark enough for white words on them and for words in them on paper. */
export const accents = ["#1d1d1b", "#a33925", "#2e5a87", "#2e6b4a", "#7a2e3d", "#5a5f66"] as const

export const simplePapers = ["A4", "Letter", "A5", "Continuous"] as const

export const simpleLimits = {
  top: { min: 10, max: 80 },
  bottom: { min: 12, max: 60 },
  column: { min: 8, max: 80 },
  closing: 3,
  /** The least room for the column that takes what is left. */
  rest: 30,
} as const

const Shown = { field: FieldPath, shown: Schema.Boolean, label: Schema.optionalKey(words(40)) }

const SimpleClosing = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("text"), text: words(400) }),
  Schema.Struct({
    kind: Schema.Literal("signature"),
    role: words(80),
    /** Whose name stands under the line, unless a name is typed. */
    party: Schema.Literals(["sender", "receiver"]),
    name: Schema.String.check(Schema.isMaxLength(80)),
  }),
  Schema.Struct({ kind: Schema.Literal("blank") }),
])

export type SimpleClosing = typeof SimpleClosing.Type

export const SimpleForm = Schema.Struct({
  simple: Schema.Literal(1),
  contract: FormTemplate.fields.contract,
  language: FormTemplate.fields.language,
  paper: Schema.Struct({
    size: Schema.Literals(simplePapers),
    top: between(simpleLimits.top.min, simpleLimits.top.max),
    bottom: between(simpleLimits.bottom.min, simpleLimits.bottom.max),
  }),
  look: Schema.Struct({
    style: Schema.Literals(["clean", "band", "ruled"]),
    accent: Schema.Literals(accents),
    font: TextStyle.fields.font,
    density: Schema.Literals(["tight", "normal", "open"]),
  }),
  logo: Schema.Struct({
    image: ImageNode.fields.image,
    size: Schema.Literals(["small", "medium", "large"]),
    at: Schema.Literals(["beside", "above"]),
  }),
  title: words(80),
  head: words(500),
  /** In the order they print. One that is not shown keeps its place. */
  facts: Schema.Array(Schema.Struct(Shown)).check(Schema.isMaxLength(40)),
  columns: Schema.Array(
    Schema.Struct({
      ...Shown,
      width: Schema.optionalKey(between(simpleLimits.column.min, simpleLimits.column.max)),
    }),
  ).check(Schema.isMaxLength(20)),
  lines: Schema.Struct({ note: Schema.Boolean, carry: Schema.Boolean }),
  amounts: Schema.Struct({
    currency: Schema.Literals(["symbol", "code"]),
    decimals: Schema.Literals([0, 2]),
  }),
  /** The total in words. */
  words: Schema.Boolean,
  note: words(500),
  closing: Schema.Array(SimpleClosing).check(Schema.isMaxLength(simpleLimits.closing)),
  terms: words(3000),
})

export type SimpleForm = typeof SimpleForm.Type

export const formLevels = ["simple", "advanced"] as const

export type FormLevel = (typeof formLevels)[number]

/** What a tenant edits: the settings of a simple form, or the template of an advanced one. */
export const FormDraft = Schema.Union([FormTemplate, SimpleForm])

export type FormDraft = typeof FormDraft.Type

export const isSimple = (draft: FormDraft): draft is SimpleForm => "simple" in draft

export const levelOf = (draft: FormDraft): FormLevel => (isSimple(draft) ? "simple" : "advanced")

/** The simple form a tenant starts from: everything as the owner's frame has it. */
export const startingForm = (contract: DocumentContract, frame: FormFrame): SimpleForm => ({
  simple: 1,
  contract: { type: contract.type, version: contract.version },
  language: frame.language,
  paper: { size: "A4", top: 20, bottom: 22 },
  look: { style: "clean", accent: "#1d1d1b", font: "sans", density: "normal" },
  logo: { size: "medium", at: "beside" },
  title: frame.title,
  head: { id: "" },
  facts: frame.facts.map(({ field, spare }) => ({ field, shown: spare !== true })),
  columns: frame.lines.columns.map(({ field, spare }) => ({ field, shown: spare !== true })),
  lines: { note: frame.lines.note !== undefined, carry: true },
  amounts: { currency: "symbol", decimals: 2 },
  words: true,
  note: { id: "" },
  closing: frame.signatures.map(({ role, party }) => ({
    kind: "signature",
    role,
    party,
    name: "",
  })),
  terms: { id: "" },
})

/** What a simple form is built from. */
export interface SimpleBuild {
  readonly contract: DocumentContract
  readonly frame: FormFrame
  readonly form: SimpleForm
  /** For the editor: what does not print stands pale in its place, so that it can be chosen. */
  readonly ghosts?: boolean
}

export const isBlank = (text: LocalizedText) => text.id.trim() === ""

export const isGhost = ({ ghosts }: SimpleBuild) => ghosts === true

export const paperFor = ({ paper }: SimpleForm) => {
  const side = paper.size === "A5" ? 10 : 16

  return {
    size: paper.size,
    margin: { top: paper.top, right: side, bottom: paper.bottom, left: side },
  } as const
}

/** The width between the margins, in millimetres. */
export const roomOf = (form: SimpleForm) => {
  const paper = paperFor(form)

  return paperOf(paper).width - paper.margin.left - paper.margin.right
}
