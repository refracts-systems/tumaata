import { Toolbar, ToolbarButton, ToolbarSeparator } from "@ui-sdk/solid/toolbar"
import { For, Show } from "solid-js"
import { Icon, type IconName } from "../icons/index.ts"
import { cn } from "../internal/classes.ts"

export interface Tool {
  readonly label: string
  readonly icon: IconName
  /** Given for a tool that turns something on and off. */
  readonly pressed?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly run: () => void
}

const styles = {
  bar: cn("inline-flex items-center gap-px shrink-0"),
  tool: cn(
    "size-7 pointer-coarse:size-11 inline-grid place-items-center p-0 border-0 bg-transparent text-text rounded-item cursor-pointer",
    "hover:bg-contentHover aria-pressed-true:bg-accentSubtle aria-pressed-true:text-accent",
    "disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent",
    "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-focusRing focus-visible:-outline-offset-2",
  ),
  line: cn("w-px h-5 mx-1.5 bg-boundaryControl shrink-0"),
}

/** Icon buttons in groups. The bar is one tab stop, and arrow keys walk through it. */
export function ToolBar(props: {
  readonly label: string
  readonly groups: ReadonlyArray<ReadonlyArray<Tool>>
}) {
  return (
    <Toolbar class={styles.bar} aria-label={props.label}>
      <For each={props.groups} keyed={false}>
        {(group, index) => (
          <>
            <Show when={index > 0}>
              <ToolbarSeparator class={styles.line} />
            </Show>
            <For each={group()} keyed={false}>
              {(tool) => (
                <ToolbarButton
                  class={styles.tool}
                  aria-label={tool().label}
                  title={tool().label}
                  aria-pressed={
                    tool().pressed === undefined ? undefined : tool().pressed ? "true" : "false"
                  }
                  disabled={tool().disabled === true}
                  onClick={() => tool().run()}
                >
                  <Icon name={tool().icon} size="sm" />
                </ToolbarButton>
              )}
            </For>
          </>
        )}
      </For>
    </Toolbar>
  )
}
