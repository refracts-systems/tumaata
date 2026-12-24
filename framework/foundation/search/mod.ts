import { type SQL, type SQLWrapper, sql } from "drizzle-orm"

/** Letters of scripts that are written without spaces: each one is a word of its own. */
const unspaced = /([\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af])/gu

/** Shorter words match too much to start a search with. */
const minimumLetters = 3

/**
 * The words of a text without case, accents, and punctuation, as `system.search_words` splits them in
 * the database. Stores that keep rows in memory use this one; a test holds the two together.
 */
export const searchWords = (text: string): ReadonlyArray<string> =>
  text
    .normalize("NFKD")
    .replaceAll(/[\u0300-\u036f]/gu, "")
    .toLowerCase()
    .replaceAll(unspaced, " $1 ")
    .split(/[^\p{Alphabetic}\p{Nd}]+/u)
    .filter((word) => word !== "")

const isSearchable = (word: string) => word.length >= minimumLetters || word.search(unspaced) >= 0

/** Whether every word of the search starts a word of the texts (ADR-0201). A blank one takes all. */
export const matchesWords = (search: string, ...texts: ReadonlyArray<string>): boolean => {
  const wanted = searchWords(search)
  const present = searchWords(texts.join(" "))

  if (search.trim() === "") return true

  return (
    wanted.some(isSearchable) &&
    wanted.every((word) => present.some((found) => found.startsWith(word)))
  )
}

/**
 * The same in a query. `document` is the expression of the table's search index, so that the index is
 * used. A search without a word of three letters matches no row; a blank one is no filter.
 */
export const wordsMatch = (document: SQLWrapper, search: string): SQL | undefined =>
  search.trim() === ""
    ? undefined
    : sql`system.search_vector(${document}) @@ system.search_query(${search})`
