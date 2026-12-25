import { cn } from "../internal/classes.ts"

const focus =
  "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-focusRing focus-visible:-outline-offset-2"

/** The workbench of the form designer (ADR-0236): a page on a desk between docked panels. */
export const formDesigner = {
  page: cn("min-h-screen lg:h-screen flex flex-col bg-canvas text-text overflow-x-clip"),
  bar: cn(
    "flex items-center gap-1 px-2 py-1 border-b border-boundary bg-content shrink-0 overflow-x-auto",
  ),
  /** The row of menus keeps its height open, so a phone wraps it. */
  topBar: cn("flex flex-wrap items-center gap-1 px-2 py-1 border-b border-boundary bg-content"),
  barName: cn("basis-40 min-w-32 max-w-56"),
  barStatus: cn("text-sm leading-sm text-muted m-0 px-2"),
  barSpace: cn("grow"),
  barLine: cn("w-px h-5 mx-1.5 bg-boundaryControl shrink-0"),
  barNote: cn("text-xs leading-xs text-muted whitespace-nowrap px-1"),
  zoom: cn("w-36 shrink-0"),
  fontName: cn("w-36 shrink-0"),
  fontSize: cn("w-14 shrink-0"),
  measure: cn("flex items-center gap-1 text-xs leading-xs text-muted shrink-0"),
  measureInput: cn("w-16"),
  sample: cn("w-52 shrink-0"),
  toolSwatch: cn(
    "size-7 pointer-coarse:size-11 p-1 shrink-0 bg-content border border-boundaryStrong rounded-item cursor-pointer disabled:opacity-40",
    focus,
  ),
  /** A column a phone has no room for. */
  spare: cn("hidden sm:table-cell"),
  notice: cn("max-w-none m-0 px-3 py-2 text-sm leading-sm border-b border-boundary bg-content"),

  panes: cn("flex gap-1 p-1 bg-content border-b border-boundary lg:hidden"),
  pane: cn(
    "grow min-h-11 border-0 rounded-item bg-transparent text-text type-label cursor-pointer aria-pressed-true:bg-accentSubtle aria-pressed-true:text-accent",
    focus,
  ),
  body: cn("grow min-h-0 grid grid-cols-1 lg:grid-cols-designer gap-1 p-1"),
  dock: cn("relative min-w-0 min-h-0 gap-1 flex-col"),
  dockStart: cn("lg:grid lg:grid-rows-library"),
  dockEnd: cn("lg:grid lg:grid-rows-properties"),
  dockCenter: cn("lg:flex"),
  /** Named for a screen reader only, and out of the rows of the dock. */
  dockTitle: cn("sr-only"),
  shown: cn("flex"),
  away: cn("hidden"),
  deskPanel: cn("grow min-h-0 min-w-0 grid"),
  reports: cn("h-36 shrink-0 grid"),

  pages: cn("grow min-h-120 lg:min-h-0 overflow-auto bg-frame"),
  pageList: cn("flex flex-col items-center gap-6 w-max min-w-full list-none m-0 p-0 pb-6"),
  ruled: cn("grid grid-cols-ruled"),
  unruled: cn("p-4 pb-0"),
  corner: cn("sticky top-0 left-0 z-1 size-5 bg-content border-r border-b border-boundary"),
  rulerTop: cn("sticky top-0 h-5 bg-content border-b border-boundary overflow-hidden"),
  rulerSide: cn("sticky left-0 w-5 bg-content border-r border-boundary overflow-hidden"),
  rulerTicks: cn("fill-none stroke-boundaryStrong"),
  rulerWords: cn("fill-muted type-ruler"),
  rulerRange: cn("fill-mark-chosen opacity-25"),
  rulerCursor: cn("stroke-mark-guide"),
  sheet: cn("relative bg-mark-on outline-1 outline-solid outline-boundaryStrong shrink-0"),
  sheetImage: cn("block w-full h-full select-none pointer-events-none"),
  pageLabel: cn("text-xs leading-xs text-muted text-center max-w-none m-0 pt-1 col-span-full"),
  surface: cn("absolute inset-0 pointer-page", focus),
  dots: cn("absolute inset-0 pointer-events-none grid-dots opacity-50"),
  /** Lays the content of the page back while its master page is worked on. */
  veil: cn("absolute pointer-events-none bg-mark-on opacity-70"),
  edges: cn("absolute inset-0 w-full h-full pointer-events-none overflow-visible"),
  edgePart: cn("fill-none stroke-mark-part"),
  edgeGroup: cn("fill-none stroke-mark-group"),
  outlineHover: cn("absolute pointer-events-none outline-1 outline-solid outline-mark-chosen"),
  outlineChosen: cn(
    "absolute pointer-events-none outline-1 outline-solid outline-mark-chosen scroll-m-10",
  ),
  chosenName: cn(
    "absolute left-0 bottom-full px-1.5 rounded-t-item bg-mark-chosen text-mark-on text-xs leading-xs font-semibold whitespace-nowrap",
  ),
  chosenSize: cn(
    "absolute right-0 top-full px-1.5 bg-mark-chosen text-mark-on text-xs leading-xs whitespace-nowrap tabular-nums",
  ),
  band: cn("absolute pointer-events-none border border-mark-chosen"),
  margin: cn("absolute pointer-events-none border border-dashed border-mark-margin"),
  dropLine: cn("absolute pointer-events-none border-2 border-mark-chosen"),
  guide: cn("absolute pointer-events-none border border-mark-guide"),
  handle: cn("absolute size-2.5 bg-mark-on border-2 border-mark-chosen pointer-page"),
  handleAcross: cn("cursor-ew-resize"),
  handleDown: cn("cursor-ns-resize"),
  handleFalling: cn("cursor-nwse-resize"),
  handleRising: cn("cursor-nesw-resize"),
  waiting: cn("py-16 text-center text-muted m-0 max-w-none"),
  sourceDesk: cn("grow min-h-120 lg:min-h-0 overflow-auto"),
  source: cn("m-0 p-3 text-xs leading-sm font-mono whitespace-pre-wrap wrap-anywhere select-text"),
  pdfDesk: cn("grow min-h-120 lg:min-h-0 p-2 flex flex-col gap-2"),

  row: cn(
    "w-full min-h-7 pointer-coarse:min-h-11 px-2 text-start text-text border-0 cursor-pointer text-sm leading-sm rounded-item hover:bg-contentHover",
    focus,
  ),
  resting: cn("bg-transparent"),
  report: cn("grid grid-cols-report items-center gap-3"),
  reportName: cn("font-semibold overflow-hidden text-ellipsis whitespace-nowrap"),
  current: cn("bg-contentActive font-semibold"),
  rowDetail: cn("text-xs leading-xs text-muted"),

  tree: cn("list-none m-0 p-0", focus),
  treeRow: cn(
    "flex items-center gap-1.5 min-h-6 pointer-coarse:min-h-11 pr-1 indent-tree rounded-item cursor-pointer text-sm leading-sm",
    "hover:bg-contentHover selected:bg-contentActive selected:font-semibold",
    focus,
  ),
  treeFold: cn(
    "size-4 pointer-coarse:size-11 shrink-0 inline-grid place-items-center p-0 border-0 bg-transparent text-muted cursor-pointer",
  ),
  treeName: cn("grow min-w-0 overflow-hidden text-ellipsis whitespace-nowrap"),
  unprinted: cn("line-through text-muted"),
  treeEye: cn(
    "size-6 pointer-coarse:size-11 shrink-0 inline-grid place-items-center p-0 border-0 bg-transparent text-muted cursor-pointer rounded-item hover:bg-contentHover",
  ),
  readingNumber: cn("w-6 shrink-0 text-end text-sm leading-sm text-muted tabular-nums"),

  tiles: cn("grid grid-cols-pair gap-x-1 list-none m-0 p-0"),
  list: cn("list-none m-0 p-0"),
  tile: cn(
    "w-full min-h-7 pointer-coarse:min-h-11 px-1.5 flex items-center gap-1.5 text-start bg-transparent text-text border-0 rounded-item cursor-grab text-sm leading-sm",
    "hover:bg-contentHover disabled:opacity-50 disabled:cursor-not-allowed",
    focus,
  ),
  tileName: cn("min-w-0 grow overflow-hidden text-ellipsis whitespace-nowrap"),
  usedMark: cn("size-1.5 shrink-0 rounded-full bg-accent"),
  note: cn("text-xs leading-xs text-muted m-0 max-w-none"),

  group: cn("border-b border-boundary pb-2 last:border-b-0"),
  groupTitle: cn(
    "min-h-7 pointer-coarse:min-h-11 py-1 text-sm leading-sm font-semibold cursor-pointer",
    focus,
  ),
  itemTitle: cn(
    "min-h-7 pointer-coarse:min-h-11 py-1 text-sm leading-sm cursor-pointer wrap-anywhere",
    focus,
  ),
  fields: cn("flex flex-col gap-1.5 m-0 p-0 border-0 min-w-0"),
  pair: cn("grid grid-cols-pair gap-x-2 gap-y-1.5 items-end"),
  item: cn("flex flex-col gap-1.5 p-2 border border-boundary rounded-item"),
  itemBar: cn("flex items-center justify-between gap-2"),
  fold: cn("flex flex-col gap-1.5"),
  itemActions: cn("inline-flex"),
  itemName: cn("text-xs leading-xs font-semibold text-muted"),
  check: cn(
    "flex items-center gap-2 min-h-7 pointer-coarse:min-h-11 text-sm leading-sm cursor-pointer",
  ),
  checkBox: cn("size-4 m-0 accent-accent"),
  swatch: cn(
    "w-12 min-h-7 pointer-coarse:min-h-11 p-1 bg-content border border-boundaryStrong rounded-item",
    focus,
  ),
  actions: cn("flex flex-wrap gap-1"),
  statusBar: cn(
    "flex flex-wrap lg:flex-nowrap items-center shrink-0 min-h-6 px-1 bg-content border-t border-boundary text-xs leading-sm text-muted tabular-nums",
  ),
  statusPart: cn("px-3 border-r border-boundary last:border-r-0 whitespace-nowrap"),
  statusPath: cn(
    "px-3 border-r border-boundary min-w-0 overflow-hidden text-ellipsis whitespace-nowrap",
  ),

  home: cn("w-full max-w-320 mx-auto px-4 md:px-7 py-6 flex flex-col gap-6"),
  /** Why a pasted form was refused, line by line. */
  refusal: cn("whitespace-pre-wrap max-h-40 overflow-auto text-sm"),
  pdf: cn("w-full h-pdf border border-boundary"),
  pdfFill: cn("w-full grow min-h-120 lg:min-h-0 border border-boundary"),
} as const
