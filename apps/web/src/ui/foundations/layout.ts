import { cn } from "../internal/classes.ts"

// Bordered fields: a soft halo outside a solid edge, as in the control recipe.
const focusHalo =
  "focus-visible:outline-3 focus-visible:outline-solid focus-visible:outline-focusHalo focus-visible:outline-offset-0 focus-visible:border-focusRing"

// On the ink bar the ring is the light shu, which keeps 3:1 against the bar and its field.
const barFocus =
  "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-barAccent focus-visible:outline-offset-2"

// Approved shell/workspace layouts. Features consume names, not arbitrary style properties.
export const layout = {
  page: cn("min-h-screen bg-canvas text-text overflow-x-clip"),

  // Shell: one ink bar across the top (E), then the workspace on the paper. There is no sidebar:
  // the bar holds the way into every workspace, and Ctrl+K opens the same list as a palette.
  // The bar scrolls away with the page, as in the mockups: it is two rows tall, and a sticky one
  // would take that from every workspace.
  bar: cn(
    "bg-bar text-onBar border-b border-frame",
    "forced-colors:bg-system-canvas forced-colors:text-system-canvastext",
  ),
  barRow: cn("flex flex-wrap items-center gap-3 max-w-320 mx-auto px-4 md:px-7 py-2"),
  brand: cn(
    "inline-flex items-center min-h-11 text-onBar font-heading font-semibold text-wordmark tracking-wordmark no-underline rounded-control",
    "forced-colors:text-system-canvastext",
    barFocus,
  ),
  // Looks like E's command field, but is a button: it opens the palette of workspaces.
  barCommand: cn(
    "flex-command min-w-0 min-h-11 px-4 flex items-center bg-barField text-onBar font-body text-sm",
    "text-start whitespace-nowrap overflow-hidden text-ellipsis cursor-pointer border border-transparent rounded-control hover:border-onBarMuted",
    "forced-colors:bg-system-buttonface forced-colors:text-system-buttontext forced-colors:border-system-buttontext",
    barFocus,
  ),
  barContext: cn(
    "min-w-0 hidden sm:inline-flex items-center gap-2 min-h-11 px-3 border border-barField rounded-control text-onBar whitespace-nowrap",
    "bar-context-fields forced-colors:text-system-canvastext",
  ),
  barContextLabel: cn("type-metadata text-onBarMuted forced-colors:text-system-canvastext"),
  barContextValue: cn("min-w-0 max-w-40 overflow-hidden text-ellipsis type-label"),
  barContextCode: cn("font-mono text-xs tabular-nums"),
  barActions: cn("flex items-center gap-1 ml-auto"),
  barMenuToggle: cn("inline-flex md:hidden"),
  barNavigation: cn(
    "hidden md:flex flex-wrap items-stretch gap-x-6 gap-y-0 w-full data-open-true:flex",
  ),
  barGroup: cn("flex flex-wrap items-center gap-x-1"),
  barGroupLabel: cn(
    "m-0 pr-2 text-onBarMuted font-body text-xs font-semibold tracking-normal whitespace-nowrap",
    "forced-colors:text-system-canvastext",
  ),
  barLink: cn(
    "inline-flex items-center min-h-11 px-2 text-onBarMuted font-body font-regular text-sm no-underline whitespace-nowrap",
    "border-b-2 border-transparent hover:text-onBar forced-colors:text-system-linktext",
    "data-active:text-onBar data-active:border-barAccent",
    "forced-colors:data-active:text-system-canvastext forced-colors:data-active:border-system-highlight",
    // A hovered current link keeps the link color the system gives it.
    "forced-colors:data-active:hover:text-onBar",
    barFocus,
  ),
  main: cn("min-w-0 w-full max-w-320 mx-auto px-4 md:px-7 pt-6 md:pt-9 pb-12 focus:outline-none"),

  notice: cn("bg-contentSubtle text-muted type-helper px-6 py-2 border-b border-boundary"),

  // Composition primitives.
  stack: cn("flex flex-col gap-4 min-w-0"),
  row: cn("flex items-center flex-wrap gap-2"),
  workspaceSplit: cn("grid grid-cols-1 xl:grid-cols-split items-start gap-6 min-w-0"),
  inspector: cn(
    "xl:sticky top-6 xl:max-h-inspector xl:overflow-y-auto",
    "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-focusRing focus-visible:outline-offset-2",
  ),
  contentGrid: cn("grid grid-cols-auto-fit gap-4"),
  tableWrap: cn("overflow-x-auto"),
  table: cn("w-full"),
  tableCell: cn("px-3 text-left"),
  actionRow: cn("flex flex-wrap gap-2 items-center"),
  // A link that stands among commands, such as "Clear filters", is pressed like one.
  commandLink: cn("inline-flex items-center min-h-11"),
  designerHost: cn("overflow-hidden border border-boundary rounded-surface bg-content"),
  detailList: cn("grid gap-0 m-0"),
  detailItem: cn(
    "grid grid-cols-detail items-baseline gap-3 py-2.5 border-b border-boundary last:border-b-0",
  ),
  detailTerm: cn("text-muted type-body"),
  detailValue: cn("m-0 min-w-0 wrap-anywhere type-body"),
  code: cn("font-mono text-xs tabular-nums"),
  muted: cn("text-muted"),
  /** A second, quieter line in a cell. */
  mutedLine: cn("block text-muted type-helper"),
  numeric: cn("text-end tabular-nums figure-face"),
  // Tenant text on a printed document keeps the line breaks it was typed with.
  printText: cn("whitespace-pre-line"),
  // A date or document number in a cell that stays at the start.
  datum: cn("tabular-nums figure-face"),
  tableRowSelected: cn("row-selected"),

  // Page header.
  workspaceHeading: cn("flex flex-wrap items-start justify-between gap-4 pb-2"),
  // The title takes the room that is left, so the commands stay beside it until it is narrow.
  workspaceTitle: cn("grid gap-1 min-w-0 grow basis-72"),
  workspaceDescription: cn("text-muted max-w-192 m-0 type-body"),
  workspaceActions: cn("flex flex-wrap items-center gap-2"),

  // Collections.
  collectionToolbar: cn("flex flex-wrap items-end justify-between gap-3 py-3"),
  collectionControls: cn("flex flex-wrap gap-2 items-end"),
  searchField: cn("w-full sm:w-64 max-w-full"),
  filterField: cn("w-full sm:w-48"),
  fieldLabel: cn("grid gap-2 text-text type-field-label"),
  resultCount: cn("type-body text-muted m-0"),
  collectionTable: cn("w-full table-fixed collection-table"),
  rowIdentity: cn("grid gap-0.5 min-w-0"),
  rowReference: cn(
    "block text-muted font-mono text-xs overflow-hidden text-ellipsis whitespace-nowrap",
  ),
  mobileReference: cn("block md:hidden"),
  statusText: cn("inline-flex items-center gap-1.5 type-status"),
  statusActive: cn("text-status-success-fg"),
  statusDisabled: cn("text-status-warning-fg"),
  quietLink: cn("text-text font-semibold no-underline hover:text-link hover:underline"),

  // Documents.
  documentGrid: cn("grid grid-cols-1 lg:grid-cols-document gap-6 lg:gap-8 pt-5"),
  documentSection: cn("min-w-0 border-t border-boundary pt-5"),
  documentAside: cn(
    "min-w-0 border-t border-l-0 lg:border-t-0 lg:border-l border-boundary pt-5 lg:pt-0 pl-0 lg:pl-6",
  ),
  objectMetadata: cn("flex flex-wrap items-center gap-3"),
  objectReference: cn("font-mono text-xs text-muted wrap-anywhere"),
  formArea: cn("max-w-168 grid gap-5"),
  formActions: cn("flex flex-wrap items-center justify-end gap-2 pt-5 border-t border-boundary"),
  emptyCollection: cn(
    "grid justify-items-start gap-2 py-10 px-6 text-muted border border-dashed border-boundaryControl rounded-surface",
  ),

  // Workspace launcher (My work).
  directoryList: cn("grid grid-cols-auto-fill gap-4 list-none m-0 p-0"),
  directoryCard: cn(
    "h-full grid grid-cols-icon items-start content-start gap-x-3.5 gap-y-1 p-5 bg-content text-text",
    "border border-boundary rounded-surface shadow-none no-underline",
    "transition-card duration-press ease-out motion-reduce:duration-none",
    "hover:border-boundaryControl motion-safe:press-card",
    focusHalo,
  ),
  directoryIcon: cn(
    "row-span-2 inline-flex items-center justify-center size-9 shrink-0 rounded-control bg-contentHover text-text",
  ),
  directoryTitle: cn("type-label text-text"),
  directoryDescription: cn("type-body text-muted"),

  authPanel: cn("w-full max-w-112 mx-auto mt-6 md:mt-20"),

  scroll: cn("overflow-x-auto"),
  // A collection table placed directly in a surface bleeds to the surface edges.
  tableBleed: cn("table-bleed"),
  skip: cn(
    "absolute top-2 left-2 z-skipLink px-3 py-2 bg-content text-text rounded-control shadow-overlay",
    "offscreen-up focus:transform-none",
  ),
}
