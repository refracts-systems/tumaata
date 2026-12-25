import type {
  MasterPage,
  Section,
} from "../../../../../framework/foundation/document-template/mod.ts"
import type { Parts } from "./model.ts"

/** Which master pages a printed page shows, and which parts stand on one. */

interface PagePlace {
  /** The page inside its section, from zero. */
  readonly index: number
  readonly count: number
}

const shows: Record<MasterPage["on"], (place: PagePlace) => boolean> = {
  all: () => true,
  first: ({ index }) => index === 0,
  rest: ({ index }) => index > 0,
  odd: ({ index }) => index % 2 === 0,
  even: ({ index }) => index % 2 === 1,
  last: ({ index, count }) => index === count - 1,
  not_last: ({ index, count }) => index < count - 1,
}

/** The place of a page among the pages of its own section. */
const placeOf = (sections: ReadonlyArray<string | undefined>, page: number): PagePlace => {
  const id = sections[page - 1]
  const own = sections.flatMap((section, index) => (section === id ? [index] : []))

  return { index: own.indexOf(page - 1), count: own.length }
}

/** The master page a person works on: the chosen one, or the last that this page shows. */
export const masterOn = (
  section: Section,
  sections: ReadonlyArray<string | undefined>,
  page: number,
  preferred?: string,
): MasterPage | undefined => {
  const shown = section.masters.filter((master) => shows[master.on](placeOf(sections, page)))

  return shown.find((master) => master.id === preferred) ?? shown.at(-1)
}

/** The master page a part is or stands on. */
export const masterOf = (parts: Parts, id: string | undefined): string | undefined => {
  const part = id === undefined ? undefined : parts.get(id)

  if (part === undefined || part.kind === "master") return part?.id

  return part.parent === null ? undefined : masterOf(parts, part.parent)
}

/** Every part on a master page. */
export const partsOnMasters = (parts: Parts): ReadonlySet<string> => {
  const found = new Set<string>()

  // A parent always comes before its children.
  for (const part of parts.values()) {
    if (part.kind === "master" || (part.parent !== null && found.has(part.parent))) {
      found.add(part.id)
    }
  }

  return found
}
