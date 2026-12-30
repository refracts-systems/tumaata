import { ATTR_GHOST, ATTR_PANE, ATTR_REVEAL, ATTR_STATUS } from "./constants";
import { keepChoices } from "./fields";
import { fadeIn, fadeOut } from "./fade";
import type { RevealMode } from "./plan";
import { Ghost, type GhostOptions } from "./ghost";
import { Memory, type MemoryOptions } from "./memory";
import { addStyles, removeStyles } from "./styles";

export type RevealOptions = {
  /** Remembers the shape under this key; without it, one is derived from the markup. */
  id?: string;
  /** How content replaces its skeleton: `smart` (the default), `together`, `sequence`, `sweep`, or a `RevealSpec` of your own. */
  reveal?: RevealMode;
  /** Read to screen readers while loading, in place of the skeleton — "Loading profile". */
  label?: string;
  /** Called once content has come in over a skeleton. */
  onReveal?: () => void;
  /** Set to `false` to neither store this shape nor draw from a stored one. */
  remember?: boolean;
  /** Set on the stylesheet skullet adds, for a Content Security Policy. */
  nonce?: string;
};

type SkeletonOptions = Pick<GhostOptions, "exact" | "refetch">;
type ContentOptions = Pick<MemoryOptions, "data" | "rendered" | "sample">;

/** Shows a skeleton of content while it loads, then crossfades to the content itself. */
export class Reveal {
  private current: HTMLElement | null = null;
  private ghost: Ghost | null = null;
  private memory: Memory | null = null;
  private arrival: Promise<void> = Promise.resolve();

  constructor(
    private element: HTMLElement,
    private options: RevealOptions = {},
  ) {
    addStyles(options.nonce);
    element.setAttribute(ATTR_REVEAL, "");
  }

  /** Shows a skeleton measured from `content`, rendered from sample data, or else the shape last shown. */
  load(content?: Node | string, options: SkeletonOptions = {}): HTMLElement {
    const loading = document.createElement("div");
    const ghost = document.createElement("div");
    ghost.setAttribute(ATTR_GHOST, "");
    if (content) ghost.append(content);
    loading.append(ghost);

    keepChoices();
    const pane = this.swap(loading);
    // Outside the skeleton, which is hidden from screen readers
    if (this.options.label) {
      const status = document.createElement("span");
      status.setAttribute(ATTR_STATUS, "");
      status.textContent = this.options.label;
      pane.prepend(status);
    }
    this.wait(loading, options);
    return pane;
  }

  show(content: Node | string, options: ContentOptions = {}): HTMLElement {
    const loading = this.element.getAttribute("aria-busy") === "true";
    const pane = this.swap(content);
    if (loading && this.options.onReveal)
      this.arrival.then(this.options.onReveal);
    this.element.removeAttribute("aria-busy");
    this.watch(pane, options);
    return pane;
  }

  /** Takes over a `pane` already drawn, perhaps by a server: a skeleton when given its `loading` element, or else content. */
  adopt(
    pane: HTMLElement,
    loading?: HTMLElement | null,
    options: ContentOptions = {},
  ) {
    this.current = pane;
    if (loading) this.wait(loading);
    else this.watch(pane, options);
    this.arrival = fadeIn(pane, this.options.reveal, { initial: true });
  }

  private wait(loading: HTMLElement, options: SkeletonOptions = {}) {
    this.element.setAttribute("aria-busy", "true");
    const { id, remember, nonce } = this.options;
    this.ghost = new Ghost(loading, {
      ...options,
      id,
      remember,
      nonce,
      settle: true,
    });
  }

  private watch(pane: HTMLElement, options: ContentOptions) {
    const { id, remember } = this.options;
    this.memory = new Memory(pane, { ...options, id, remember });
  }

  private swap(content: Node | string) {
    this.memory?.destroy();
    this.ghost?.destroy();
    this.memory = this.ghost = null;

    const pane = document.createElement("div");
    pane.setAttribute(ATTR_PANE, "");
    pane.append(content);

    const previous = this.current;
    this.current = pane;

    // Popped out before the new pane lands, while it still measures where it stood
    if (previous) fadeOut(previous).then(() => previous.remove());
    this.element.append(pane);
    this.arrival = fadeIn(pane, this.options.reveal, { initial: !previous });

    return pane;
  }

  destroy() {
    this.memory?.destroy();
    this.ghost?.destroy();
    removeStyles();
  }
}
