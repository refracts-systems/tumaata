import { useSpeech } from "./language.ts"
import type { Block } from "./simple-blocks.ts"
import { useSimple } from "./simple-state.ts"
import type { WordName } from "./words.ts"

const names = {
  logo: "logo",
  head: "headText",
  title: "documentTitle",
  words: "inWords",
  note: "closingNote",
  terms: "terms",
  data: "documentData",
} as const satisfies Record<Exclude<Block["kind"], "facts" | "columns" | "closing">, WordName>

/** What a block of the page is called on its button and above its tools. */
export const useBlockName = () => {
  const editor = useSimple()
  const { t, say } = useSpeech()

  return (block: Block) => {
    if (!("index" in block)) return t(names[block.kind])

    if (block.kind === "closing") return `${t("closingColumn")} ${block.index + 1}`
    const label = say(editor.labelOf(block.kind, block.index))

    return block.kind === "columns" ? `${t("columnNamed")} ${label}` : label
  }
}
