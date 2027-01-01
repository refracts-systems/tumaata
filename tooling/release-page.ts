// Writes the notes of a version as the page of its release (ADR-0307). That page breaks a line wherever the
// text does, and has no folder that a link could start from, unlike the same file in the repository.

import { readFile } from "node:fs/promises"

import { isMain } from "./entrypoint.ts"

/** A line that begins something of its own, and is not the rest of the sentence above it. */
const startsBlock = (line: string) => /^(?:\s*$|#|```|>|\||\s*[-*] |\s*\d+\. )/u.test(line)

const joinWrappedLines = (text: string) => {
  const lines: string[] = []
  let inCode = false

  for (const line of text.split("\n")) {
    const above = lines.at(-1)
    const fence = line.startsWith("```")
    const ownLine = inCode || startsBlock(line) || !above || /^(?:#|```|\|)/u.test(above)

    if (ownLine) lines.push(line)
    else lines[lines.length - 1] = `${above} ${line.trim()}`

    if (fence) inCode = !inCode
  }

  return lines.join("\n")
}

/** `files` is the address under which the files of the version are found. */
export const releasePage = (notes: string, files: string) =>
  joinWrappedLines(notes.replaceAll("](../../", `](${files}/`))

if (isMain(import.meta.url)) {
  const [notes, files] = process.argv.slice(2)

  if (notes === undefined || files === undefined) {
    throw new Error("usage: release-page.ts <notes> <address of the files>")
  }

  process.stdout.write(releasePage(await readFile(notes, "utf8"), files))
}
