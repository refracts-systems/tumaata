import { extractText, getDocumentProxy } from "unpdf"

/** The text of each page as PDF.js reads it: a reader that shares no code with our engine. */
export const pdfPages = async (pdf: Uint8Array): Promise<ReadonlyArray<string>> => {
  // PDF.js takes the buffer it is given.
  const { text } = await extractText(await getDocumentProxy(Uint8Array.from(pdf)))

  return text
}
