import type { JSX } from "@solidjs/web"
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/solid/tabs"
import { createSignal, For, Show, untrack } from "solid-js"
import { cn } from "../internal/classes.ts"

export interface DockTab {
  readonly value: string
  readonly label: string
  /** Built when the tab is opened. */
  readonly content: () => JSX.Element
}

const styles = {
  root: cn("flex flex-col min-h-0 min-w-0 bg-content rounded-item overflow-hidden"),
  list: cn(
    "flex shrink-0 gap-px pt-1 px-1 bg-contentSubtle border-b border-boundary overflow-x-auto",
  ),
  tab: cn(
    "min-h-7 pointer-coarse:min-h-11 px-2 border border-b-0 border-transparent bg-transparent text-muted text-sm leading-sm whitespace-nowrap cursor-pointer rounded-t-item",
    "hover:text-text selected:bg-content selected:text-text selected:font-semibold selected:border-boundary",
    "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-focusRing focus-visible:-outline-offset-2",
  ),
  panel: cn("grow min-h-0 min-w-0 overflow-auto flex flex-col focus-visible:outline-none"),
  padded: cn("p-2"),
}

/** Panels that share one place in a workbench. The caller may drive which one is open. */
export function DockTabs(props: {
  readonly label: string
  readonly items: ReadonlyArray<DockTab>
  readonly value?: string
  readonly onChange?: (value: string) => void
  /** The content reaches the edges and scrolls by itself. */
  readonly bare?: boolean
}) {
  const [local, setLocal] = createSignal(untrack(() => props.items[0]?.value ?? ""))
  const open = () => props.value ?? local()

  return (
    <Tabs
      class={styles.root}
      value={open()}
      onValueChange={(next) => {
        if (next === null) return
        setLocal(next)
        props.onChange?.(next)
      }}
    >
      <TabsList class={styles.list} aria-label={props.label}>
        <For each={props.items} keyed={false}>
          {(item) => (
            <TabsTab class={styles.tab} value={item().value}>
              {item().label}
            </TabsTab>
          )}
        </For>
      </TabsList>
      <For each={props.items} keyed={false}>
        {(item) => (
          <TabsPanel
            class={[styles.panel, props.bare !== true && styles.padded]}
            value={item().value}
          >
            <Show when={open() === item().value}>{untrack(() => item().content())}</Show>
          </TabsPanel>
        )}
      </For>
    </Tabs>
  )
}
