import { cn } from "../internal/classes.ts"

const focus =
  "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-focusRing focus-visible:-outline-offset-2"

/** The layout of the form designer (ADR-0235): a page on a desk, with a panel on each side. */
export const formDesigner = {
  page: cn("min-h-screen lg:h-screen flex flex-col bg-canvas text-text overflow-x-clip"),
  bar: cn(
    "flex flex-wrap items-center gap-2 px-4 py-2 border-b border-boundary bg-content shrink-0",
  ),
  barName: cn("grow basis-52 min-w-0 max-w-96"),
  barStatus: cn("type-helper text-muted m-0"),
  barSpace: cn("grow"),
  /** A column a phone has no room for. */
  spare: cn("hidden sm:table-cell"),
  notice: cn(
    "max-w-none m-0 px-4 py-2 type-body border-b border-boundary bg-contentHover shrink-0",
  ),
  body: cn("grow min-h-0 grid grid-cols-1 lg:grid-cols-designer"),
  panel: cn("min-w-0 min-h-0 overflow-y-auto bg-content border-boundary p-4 flex flex-col gap-4"),
  panelStart: cn("border-b lg:border-b-0 lg:border-r"),
  panelEnd: cn("border-t lg:border-t-0 lg:border-l"),
  desk: cn("min-w-0 min-h-0 flex flex-col bg-contentActive"),
  pages: cn("grow min-h-96 lg:min-h-0 overflow-auto p-6"),
  pageList: cn("flex flex-col items-center gap-6 w-max min-w-full"),
  sheet: cn("relative bg-onAction outline-1 outline-solid outline-frame shrink-0"),
  sheetImage: cn("block w-full h-full select-none pointer-events-none"),
  pageLabel: cn("type-helper text-muted text-center max-w-none m-0 mb-2"),
  surface: cn("absolute inset-0 pointer-page", focus),
  outlineHover: cn(
    "absolute pointer-events-none outline-1 outline-solid outline-status-info-fg outline-offset-2",
  ),
  outlineChosen: cn(
    "absolute pointer-events-none outline-2 outline-solid outline-accent outline-offset-2",
  ),
  margin: cn("absolute pointer-events-none border border-dashed border-status-info-border"),
  dropLine: cn("absolute pointer-events-none border-2 border-status-info-fg"),
  guide: cn("absolute pointer-events-none border border-dashed border-accent"),
  handle: cn("absolute size-3 bg-content border-2 border-accent pointer-page"),
  handleRight: cn("cursor-ew-resize"),
  handleBottom: cn("cursor-ns-resize"),
  handleCorner: cn("cursor-nwse-resize"),
  waiting: cn("py-16 text-center text-muted m-0"),

  problems: cn("shrink-0 max-h-64 overflow-y-auto border-t border-boundary bg-content px-4 py-3"),
  problemList: cn("list-none m-0 mt-2 p-0"),
  row: cn(
    "w-full min-h-11 px-2 text-start bg-transparent text-text border-0 cursor-pointer type-body rounded-item hover:bg-contentHover",
    focus,
  ),
  rowDetail: cn("type-helper text-muted"),

  tree: cn("list-none m-0 p-0"),
  treeRow: cn(
    "grid grid-cols-tree-row items-center gap-2 min-h-11 pr-2 indent-tree rounded-item cursor-pointer type-body",
    "hover:bg-contentHover selected:bg-contentActive selected:font-semibold",
    focus,
  ),
  treeName: cn("min-w-0 overflow-hidden text-ellipsis whitespace-nowrap"),

  tiles: cn("grid grid-cols-pair gap-2 list-none m-0 p-0"),
  tile: cn(
    "w-full min-h-11 px-3 text-start bg-content text-text border border-boundaryControl rounded-control cursor-grab type-body",
    "hover:bg-contentHover disabled:opacity-50 disabled:cursor-not-allowed",
    focus,
  ),
  note: cn("type-helper text-muted m-0"),

  group: cn("border-b border-boundary pb-4 last:border-b-0"),
  groupTitle: cn("min-h-11 py-3 type-label cursor-pointer", focus),
  itemTitle: cn("min-h-11 py-3 type-body cursor-pointer wrap-anywhere", focus),
  fields: cn("flex flex-col gap-3 m-0 p-0 border-0 min-w-0"),
  pair: cn("grid grid-cols-pair gap-3 items-end"),
  item: cn("flex flex-col gap-3 p-3 border border-boundary rounded-control"),
  itemBar: cn("flex items-center justify-between gap-2 -my-1"),
  fold: cn("flex flex-col gap-3"),
  itemActions: cn("inline-flex"),
  itemName: cn("type-field-label text-muted"),
  check: cn("flex items-center gap-2 min-h-11 type-body cursor-pointer"),
  checkBox: cn("size-5 m-0 accent-accent"),
  swatch: cn("w-full min-h-11 p-1 bg-content border border-boundaryStrong rounded-control", focus),
  actions: cn("flex flex-wrap gap-2"),
  view: cn("w-48"),

  home: cn("w-full max-w-320 mx-auto px-4 md:px-7 py-6 flex flex-col gap-6"),
  pdf: cn("w-full h-pdf border border-boundary"),
} as const
