import { cn } from "../internal/classes.ts"

const focus =
  "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-focusRing focus-visible:outline-offset-2"

/** The screen of a simple form (ADR-0237): the printed page, set in place, and a few choices. */
export const simpleForm = {
  page: cn("min-h-screen flex flex-col bg-canvas text-text"),
  bar: cn("flex flex-wrap items-center gap-3 px-4 py-3 bg-content border-b border-boundary"),
  name: cn("basis-64 min-w-0"),
  path: cn(
    "flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 bg-contentSubtle border-b border-boundary",
  ),
  steps: cn("flex items-center gap-3 list-none m-0 p-0 text-sm leading-sm"),
  step: cn("text-muted"),
  stepHere: cn("font-semibold text-text"),
  pathNote: cn("grow basis-72 text-sm leading-sm text-muted m-0 max-w-none"),
  body: cn("grid grid-cols-1 xl:grid-cols-split items-start gap-6 p-4"),
  work: cn("min-w-0 flex flex-col gap-3"),
  tools: cn("flex flex-wrap items-end gap-2"),
  sample: cn("w-52"),
  desk: cn("min-w-0 overflow-x-auto pb-6"),
  /** On paper the marks keep one colour, whatever the theme. */
  spot: cn(
    "absolute p-0 bg-transparent border border-transparent rounded-item cursor-pointer hover:border-mark-chosen",
    "aria-expanded:border-mark-chosen aria-expanded:border-2",
    "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-mark-chosen",
  ),
  spotOver: cn("border-2 border-mark-guide"),
  panel: cn(
    "absolute z-1 w-80 max-w-full p-4 flex flex-col gap-3 bg-content text-text border border-boundary rounded-surface shadow-overlay",
  ),
  panelTitle: cn("type-label m-0"),
  tray: cn("flex flex-wrap items-center gap-2 p-3 border border-dashed border-boundaryControl"),
  trayName: cn("type-field-label"),
  aside: cn("flex flex-col gap-2 p-4 bg-content border border-boundary rounded-surface"),
  problem: cn("text-start text-link underline bg-transparent border-0 p-0 cursor-pointer", focus),
} as const
