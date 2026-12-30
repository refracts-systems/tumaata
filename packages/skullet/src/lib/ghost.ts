import {
  ATTR_BAR,
  ATTR_BLOCK,
  ATTR_LAYER,
  ATTR_EXITING,
  ATTR_GHOST,
  ATTR_INACTIVE,
  ATTR_LOADING,
  ATTR_OWN,
  ATTR_REVEAL,
  ATTR_SNAPSHOT,
  ATTR_STANDIN,
  GHOSTED,
  UNCOVER,
} from "./constants";
import { reportLoading } from "./debug";
import { blockSubmit, returnChoices, setApart } from "./fields";
import { native } from "./native";
import { noteSkeleton } from "./plan";
import { isDev, warnOnce } from "./dev";
import { changesSkeleton, markCovered, measureSkeleton } from "./measure";
import { flushShapes, forgetShape, recallShape, recallStored } from "./shapes";
import {
  attempt,
  drawTogether,
  prepareSkeleton,
  shadow,
  shimmer,
} from "./shimmer";
import { autoKey, restore } from "./snapshot";
import { fillStored } from "./stored";
import { addStyles, removeStyles } from "./styles";
import { canParse } from "./trusted";
import { DRAWN, watchTheme } from "./watch";

export type GhostOptions = {
  /** Remembers the shape under this key; without it, one is derived from the markup. */
  id?: string;
  /** The ghost was rendered from real data, so it beats any remembered shape. */
  exact?: boolean;
  /** Its data is still set: a refetch over what's on screen, not a new load. */
  refetch?: boolean;
  /** `false` draws from no remembered shape. */
  remember?: boolean;
  /** Measures in a microtask, with every skeleton mounting beside it and after their effects, where a sample may size itself. */
  settle?: boolean;
  /** For the stylesheet, where nothing has added it yet. */
  nonce?: string;
};

type Source = "ghost" | "recall" | "fallback";

// Its own formatting context keeps the lines' margins in, or the page moves up by them as content lands
const fallback = () => {
  const lines = [100, 90, 60].map((width) => {
    const line = document.createElement("div");
    line.setAttribute(ATTR_BLOCK, "");
    line.style.cssText = `width:${width}%;height:0.75em;margin:0.5em 0;border-radius:0.25em`;
    return line;
  });
  const holder = document.createElement("div");
  holder.style.display = "flow-root";
  holder.append(...lines);
  return holder;
};

// In the document before any script ran: server-rendered, so already painted at the shape it has
const served = new WeakSet<Element>(
  typeof document === "undefined"
    ? []
    : document.querySelectorAll(`[${ATTR_LOADING}]`),
);

// What an ancestor can change of a skeleton without resizing or mutating it
const INHERITED = ["font", ...DRAWN];

const loadingSizes = new WeakMap<
  Element,
  {
    width: number;
    height: number;
    guessed: boolean;
    /** Each image's height in the skeleton, in document order — 0 for one nothing sizes until it loads. */
    images: number[];
  }
>();

/** The size a reveal's skeleton last measured at, taken once by whatever replaces it. */
export function takeLoadingSize(reveal: Element | null) {
  if (!reveal) return undefined;
  const size = loadingSizes.get(reveal);
  loadingSizes.delete(reveal);
  return size;
}

function child(root: HTMLElement, attribute: string) {
  for (const element of root.children) {
    if (element.hasAttribute(attribute)) return element as HTMLElement;
  }
  const element = document.createElement("div");
  element.setAttribute(attribute, "");
  root.append(element);
  return element;
}

// What a server couldn't draw without data leaves its holder empty
const hasContent = (element: Element) =>
  !!element.querySelector(`:scope > :not([${ATTR_STANDIN}]:empty)`) ||
  !!element.textContent?.trim();

/** Draws a skeleton over content laid out unseen in `root`, so it takes exactly the content's space. */
// System colours follow color-scheme, which a page dark by a media query alone never sets: its skeletons stay light
function checkColorScheme(root: HTMLElement) {
  const style = getComputedStyle(root);
  if (
    style.colorScheme === "normal" &&
    style.getPropertyValue("--skullet-base").includes("light-dark(") &&
    matchMedia("(prefers-color-scheme: dark)").matches
  ) {
    warnOnce(
      "color-scheme",
      "This page sets no `color-scheme`, so skeletons use their light colours. If it has a dark mode, set it there — `:root { color-scheme: light dark }` to follow the OS, or `.dark { color-scheme: dark }` for a class.",
    );
  }
}

type State = { drawn: string; boxes: number[] };

const same = (a: State, b: State) =>
  a.drawn === b.drawn &&
  a.boxes.length === b.boxes.length &&
  a.boxes.every((side, i) => Math.abs(side - b.boxes[i]!) < 0.01);

const opening = new Set<Ghost>();
let waiting = 0; // Microtasks to come: the last opens them all, once everything mounting has run
const checking = new Set<Ghost>();

export class Ghost {
  private ghost: HTMLElement;
  private snapshot: HTMLElement;
  private layer: HTMLElement;
  private source: Source | null = null;
  private hadContent = false;
  private stored = false; // Drawn from an earlier visit, its text only widths to fill
  private stale = false;
  private measured: State = { drawn: "", boxes: [] };
  private mutations: MutationObserver | null = null;
  private resize: ResizeObserver | null = null;
  private theme: Element | null = null;

  constructor(
    private root: HTMLElement,
    private options: GhostOptions = {},
  ) {
    addStyles(options.nonce);
    (root as HTMLElement & { [GHOSTED]?: boolean })[GHOSTED] = true;
    root.setAttribute(ATTR_LOADING, "");
    root.setAttribute("aria-hidden", "true");
    root.inert = true;

    this.ghost = child(root, ATTR_GHOST);
    this.snapshot = child(root, ATTR_SNAPSHOT);
    this.layer = child(root, ATTR_LAYER);
    // A framework mounting it must never be handed an error: it would take its whole tree down
    attempt(() => {
      blockSubmit(root);
      setApart(this.ghost, root, ATTR_GHOST);
      returnChoices();
    });
    attempt(() => this.start());
    // A microtask is still before paint
    if (!options.settle) {
      Ghost.open([this]);
      return;
    }
    opening.add(this);
    waiting++;
    queueMicrotask(() => {
      if (--waiting) return;
      const ghosts = [...opening];
      opening.clear();
      Ghost.open(ghosts);
    });
  }

  private start() {
    const { root, options } = this;
    shadow(this.layer);

    this.hadContent = hasContent(this.ghost);
    if (isDev) checkColorScheme(root);

    // Turned off after a shape was stored: what was kept goes too, not just what's next
    if (options.remember === false) {
      const key = options.id ?? autoKey(this.ghost);
      if (key) forgetShape(key);
    }

    const reveal = root.closest(`[${ATTR_REVEAL}]`);
    if (reveal) {
      noteSkeleton(reveal, {
        served: served.has(root),
        refetch: !!options.refetch && this.hadContent,
      });
    }
    this.choose();
  }

  private static open(ghosts: Ghost[]) {
    Ghost.update(ghosts);
    for (const ghost of ghosts) attempt(() => ghost.watch());
  }

  private static update(ghosts: Ghost[]) {
    for (const ghost of ghosts) attempt(() => ghost.rechoose());
    drawTogether(ghosts.map((ghost) => () => ghost.measure()));
    // Their own marks, which change nothing they measured
    for (const ghost of ghosts) ghost.mutations?.takeRecords();
  }

  private static recheck = () => {
    const ghosts = [...checking].filter((ghost) =>
      attempt(() => ghost.stale || !same(ghost.state(), ghost.measured)),
    );
    checking.clear();
    Ghost.update(ghosts);
  };

  private watch() {
    const { root } = this;
    // Covered paint is marked now; the inline script's stand-in sheet can go
    (root as HTMLElement & { [UNCOVER]?: () => void })[UNCOVER]?.();

    this.mutations = new MutationObserver((records) => {
      // A framework rendering again can add a field, or write its form back
      if (
        records.some(
          ({ type, attributeName }) =>
            type === "childList" || attributeName === "form",
        )
      ) {
        setApart(this.ghost, root, ATTR_GHOST);
        this.mutations!.takeRecords();
      }
      if (changesSkeleton(this.ghost, records)) this.schedule();
    });
    this.mutations.observe(this.ghost, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
    // None in jsdom, which has no layout to follow
    this.resize =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            this.refill();
            this.check();
          });
    this.resize?.observe(root);
    this.theme = watchTheme(this.layer.shadowRoot!, this.check);
    root.addEventListener("load", this.loaded, true);
    addEventListener("resize", this.check);
    // Resolved already unless measuring found one to load, and Safari fires no `loadingdone`
    if (document.fonts?.status === "loading") {
      document.fonts.ready.then(() => {
        this.refill();
        this.schedule();
      });
    }
    // Whatever mounted it may have resized it since, before it's first painted
    this.check();
  }

  // Words are counted out in the font on hand; as it changes they're recounted before paint, so nothing moves
  private refill() {
    if (!this.stored || this.root.closest(`[${ATTR_EXITING}]`)) return;
    if (fillStored(this.snapshot)) this.stale = true;
  }

  private schedule = () => {
    this.stale = true;
    this.check();
  };

  // An image can only change the boxes; a stylesheet, anything
  private loaded = ({ target }: Event) => {
    if ((target as Element).localName === "img") this.check();
    else this.schedule();
  };

  // An observer's first report is of the box already measured, so it only looks for a difference
  private check = () => {
    // Leaving: re-measuring a pane pinned at its last size would redraw what's fading out
    if (this.root.closest(`[${ATTR_EXITING}]`)) return;
    if (!checking.size) requestAnimationFrame(Ghost.recheck);
    checking.add(this);
  };

  private rechoose() {
    const has = hasContent(this.ghost);
    if (has !== this.hadContent) {
      this.hadContent = has;
      this.choose();
    }
  }

  private get active() {
    // Unchosen, as choosing failed: what's mounted is still there to draw from
    return (this.source ?? "ghost") === "ghost" ? this.ghost : this.snapshot;
  }

  // What the bones were drawn from, far cheaper to read than measuring again
  private state(): State {
    const { left, top, width, height } = this.root.getBoundingClientRect();
    const style = getComputedStyle(this.root);
    // On the page, so scrolling changes nothing
    const boxes = [left + scrollX, top + scrollY, width, height];
    for (const element of this.active.querySelectorAll(":not(svg *)")) {
      const box = native(element).getBoundingClientRect();
      boxes.push(box.left - left, box.top - top, box.width, box.height);
    }
    return {
      drawn: [
        document.documentElement.clientWidth,
        devicePixelRatio,
        ...INHERITED.map((name) => style.getPropertyValue(name)),
      ].join("|"),
      boxes,
    };
  }

  private choose() {
    let next: Source = "fallback";
    let html: string | null = null;
    let stored = false;

    // Re-shaping a skeleton already on screen would move the page — keep it
    const settled = this.options.exact || served.has(this.root);
    // A remembered shape is the shown content, which has none of the author's own skeletons
    const own = !!this.ghost.querySelector(`[${ATTR_OWN}]`);
    if ((settled || own) && this.hadContent) {
      next = "ghost";
    } else {
      const key =
        this.options.remember !== false &&
        (this.options.id ?? autoKey(this.ghost));
      if (key) {
        flushShapes(key);
        html = recallShape(key);
        stored = html === null;
        html ??= recallStored(key);
      }
      if (html && canParse()) next = "recall";
      else if (this.hadContent) next = "ghost";
    }

    if (next !== this.source) {
      if (next === "recall" && html) {
        const shape = restore(html, stored, this.root);
        setApart(shape, this.root, ATTR_SNAPSHOT);
        this.snapshot.replaceChildren(shape);
        if (stored) fillStored(this.snapshot);
        this.stored = stored;
      } else if (next === "fallback") {
        this.snapshot.replaceChildren(fallback());
        warnOnce(
          `fallback:${this.options.id}`,
          `Nothing to draw a skeleton from${this.options.id ? ` for "${this.options.id}"` : ""}. Pass \`sample\` data, or an \`id\` so its shape is remembered after the first load. For a lone placeholder box, use \`SkeletonBox\`.`,
        );
      } else {
        this.snapshot.replaceChildren();
      }
    }

    this.ghost.toggleAttribute(ATTR_INACTIVE, next !== "ghost");
    this.snapshot.toggleAttribute(ATTR_INACTIVE, next === "ghost");
    this.source = next;

    reportLoading(
      this.root.closest(`[${ATTR_REVEAL}]`),
      next === "recall"
        ? "remembered shape"
        : next === "fallback"
          ? "fallback"
          : this.options.exact
            ? "data"
            : served.has(this.root)
              ? "server render"
              : "sample",
    );
  }

  // Only reads; what it returns draws
  private measure() {
    const { active } = this;
    this.stale = false;
    this.measured = this.state();
    let covered = new Set<Element>();
    const rects = measureSkeleton(active, this.layer, {
      mark: false,
      onCovered: (found) => (covered = found),
    });
    const draw = prepareSkeleton(this.layer, rects);

    const reveal = this.root.closest(`[${ATTR_REVEAL}]`);
    if (reveal) {
      loadingSizes.set(reveal, {
        width: this.root.offsetWidth,
        height: this.root.offsetHeight,
        // Drawn from real data, so a sample would have changed nothing
        guessed: !(this.options.exact && this.source === "ghost"),
        images: [...active.querySelectorAll("img")].map(
          (image) => image.getBoundingClientRect().height,
        ),
      });
    }
    return () => {
      markCovered(active, covered);
      return draw();
    };
  }

  // Bones keep shimmering until they are removed, so a skeleton fading out stays alive
  destroy() {
    // Gone before it was measured: its bones still fade out
    if (opening.delete(this)) Ghost.open([this]);
    checking.delete(this);
    this.mutations?.disconnect();
    this.resize?.disconnect();
    this.theme?.remove();
    this.root.removeEventListener("load", this.loaded, true);
    removeEventListener("resize", this.check);
    removeStyles();
  }
}

/** Draws a cloned skeleton again, as a clone leaves every shadow root behind. */
export function redraw(
  copy: Element,
  options: Pick<GhostOptions, "id" | "remember">,
) {
  const loading = copy.querySelector<HTMLElement>(`[${ATTR_LOADING}]`);
  if (loading) new Ghost(loading, { ...options, exact: true }).destroy();
  // Any other box is drawn as a bone
  for (const box of copy.querySelectorAll<HTMLElement>(
    `[${ATTR_OWN}] [${ATTR_BAR}]`,
  )) {
    shimmer(box);
  }
}
