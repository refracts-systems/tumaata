import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "@ui-sdk/solid/menu"
import { Menubar } from "@ui-sdk/solid/menubar"
import { For, Show } from "solid-js"
import { Icon } from "../icons/index.ts"
import { cn } from "../internal/classes.ts"

export interface MenuCommand {
  readonly label: string
  /** Shown beside the label, such as `mod+s`. The screen runs the shortcut itself. */
  readonly shortcut?: string | undefined
  /** Given for a command that turns something on and off. */
  readonly pressed?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly run: () => void
}

export interface MenuOfCommands {
  readonly label: string
  /** Groups of commands, with a line between them. */
  readonly groups: () => ReadonlyArray<ReadonlyArray<MenuCommand>>
}

const styles = {
  bar: cn("flex items-center"),
  trigger: cn(
    "min-h-7 pointer-coarse:min-h-11 px-2 border-0 bg-transparent text-text text-sm leading-sm rounded-item cursor-pointer",
    "hover:bg-contentHover aria-expanded:bg-contentHover",
    "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-focusRing focus-visible:-outline-offset-2",
  ),
  content: cn(
    "z-sticky min-w-56 p-1 bg-content text-text border border-boundary rounded-menu shadow-floating origin-popup animate-pop focus-visible:outline-none",
  ),
  item: cn(
    "flex items-center gap-2 min-h-7 pointer-coarse:min-h-11 px-2 rounded-item text-sm leading-sm cursor-pointer outline-none select-none",
    "data-highlighted:bg-contentHover data-disabled:opacity-50 data-disabled:cursor-not-allowed",
  ),
  mark: cn("size-4 inline-flex shrink-0"),
  label: cn("grow pr-4 whitespace-nowrap"),
  line: cn("h-px my-1 bg-boundary"),
}

function Entry(props: { readonly command: MenuCommand }) {
  return (
    <Show
      when={props.command.pressed !== undefined}
      fallback={
        <MenuItem
          class={styles.item}
          disabled={props.command.disabled === true}
          shortcut={props.command.shortcut}
          onSelect={() => props.command.run()}
        >
          <span class={styles.mark} aria-hidden="true" />
          <span class={styles.label}>{props.command.label}</span>
        </MenuItem>
      }
    >
      <MenuCheckboxItem
        class={styles.item}
        value={props.command.label}
        checked={props.command.pressed === true}
        disabled={props.command.disabled === true}
        closeOnSelect
        onCheckedChange={() => props.command.run()}
      >
        <span class={styles.mark}>
          <MenuItemIndicator>
            <Icon name="state.on" size="sm" />
          </MenuItemIndicator>
        </span>
        <span class={styles.label}>{props.command.label}</span>
      </MenuCheckboxItem>
    </Show>
  )
}

/** The menus of a workbench, in one row with one tab stop. */
export function MenuBar(props: {
  readonly label: string
  readonly menus: ReadonlyArray<MenuOfCommands>
}) {
  return (
    <Menubar class={styles.bar} aria-label={props.label}>
      <For each={props.menus} keyed={false}>
        {(menu) => (
          <Menu container={document.body}>
            <MenuTrigger class={styles.trigger}>{menu().label}</MenuTrigger>
            <MenuContent class={styles.content} side="bottom" align="start" sideOffset={4}>
              <For each={menu().groups()} keyed={false}>
                {(group, index) => (
                  <>
                    <Show when={index > 0}>
                      <MenuSeparator class={styles.line} />
                    </Show>
                    <For each={group()} keyed={false}>
                      {(command) => <Entry command={command()} />}
                    </For>
                  </>
                )}
              </For>
            </MenuContent>
          </Menu>
        )}
      </For>
    </Menubar>
  )
}
