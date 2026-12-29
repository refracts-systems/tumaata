import {
  isBlank,
  isGhost,
  paperFor,
  roomOf,
  type SimpleBuild,
  type SimpleClosing,
} from "./simple.ts"
import { type MasterPage, paperOf, type Section, type TemplateNode } from "./template.ts"

const ink = "#1d1d1b"

/** What stands below the totals of a simple form: a note, up to three columns, and a page of terms. */

export const pageFooter = ({ contract, form }: SimpleBuild, id: string): MasterPage => {
  const paper = paperFor(form)
  const half = roomOf(form) / 2
  const y = (paperOf(paper).height ?? 0) - Math.min(14, paper.margin.bottom - 4)

  return {
    id,
    name: "Kaki halaman",
    on: "all",
    children: [
      {
        id: `${id}-title`,
        kind: "text",
        style: "small",
        at: { x: paper.margin.left, y, width: half },
        runs: [{ field: contract.title, color: ink }],
      },
      {
        id: `${id}-page`,
        kind: "text",
        style: "small",
        text: { align: "end" },
        at: { x: paper.margin.left + half, y, width: half },
        runs: [
          { text: { id: "Halaman ", en: "Page " } },
          { page: "number" },
          { text: { id: " dari ", en: " of " } },
          { page: "total" },
        ],
      },
    ],
  }
}

export const notePart = (build: SimpleBuild): ReadonlyArray<TemplateNode> => {
  const { note } = build.form

  if (!isBlank(note)) {
    return [{ id: "note", name: "Catatan", kind: "text", above: 2, runs: [{ text: note }] }]
  }

  return isGhost(build)
    ? [
        {
          id: "note",
          kind: "text",
          above: 2,
          text: { color: "#b9b4a8" },
          runs: [{ text: { id: "+ Catatan", en: "+ Note" } }],
        },
      ]
    : []
}

const closingPart =
  ({ frame }: SimpleBuild) =>
  (closing: SimpleClosing, index: number): TemplateNode => {
    const id = `closing-${index + 1}`

    if (closing.kind === "text") return { id, kind: "text", runs: [{ text: closing.text }] }

    if (closing.kind === "blank") return { id, kind: "text", runs: [] }

    const party = closing.party === "sender" ? frame.sender : frame.receiver.name

    return {
      id,
      kind: "signature",
      role: [{ text: closing.role }],
      signer: [closing.name.trim() === "" ? { field: party } : { text: { id: closing.name } }],
      space: 18,
    }
  }

export const closingParts = (build: SimpleBuild): ReadonlyArray<TemplateNode> =>
  build.form.closing.length === 0
    ? []
    : [
        {
          id: "closing",
          name: "Tanda tangan",
          kind: "group",
          layout: "row",
          gap: build.form.paper.size === "A5" ? 10 : 24,
          keep: true,
          above: 6,
          children: build.form.closing.map(closingPart(build)),
        },
      ]

export const termsSection = (build: SimpleBuild): ReadonlyArray<Section> => {
  const { terms } = build.form

  return isBlank(terms)
    ? []
    : [
        {
          id: "terms",
          name: "Syarat",
          paper: paperFor(build.form),
          gap: 4,
          masters: [pageFooter(build, "terms-footer")],
          children: [
            {
              id: "terms-title",
              kind: "text",
              style: "strong",
              runs: [{ text: { id: "Syarat dan ketentuan", en: "Terms and conditions" } }],
            },
            { id: "terms-text", kind: "text", runs: [{ text: terms }] },
          ],
        },
      ]
}
