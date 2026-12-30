import { ATTR_REVEAL } from "./constants";
import { debugging, reportReveal } from "./debug";
import { isDev, sampleFrom, warnOnce } from "./dev";
import { readTogether } from "./fade";
import { rejoin } from "./fields";
import { takeLoadingSize } from "./ghost";
import { changesSkeleton } from "./measure";
import {
  abandonShape,
  forgetShape,
  keepShape,
  rememberShape,
  shapeEra,
  trackShape,
} from "./shapes";
import { attempt } from "./shimmer";
import { autoKey } from "./snapshot";

export type MemoryOptions = {
  id?: string;
  /** What the content was rendered from, for the `sample` dev hint. */
  data?: unknown;
  /** The content is rendered from data by a function, which only `sample` or an `id` can stand in for. */
  rendered?: boolean;
  /** A `sample` was passed. */
  sample?: boolean;
  /** `false` remembers nothing. */
  remember?: boolean;
};

const SAVE_DELAY = 250;

/** Remembers the shape of shown content, so its next skeleton can be drawn from it. */
export class Memory {
  private key: string | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private mutations: MutationObserver | null = null;
  private resize: ResizeObserver | null = null;
  private size = ""; // As last saved
  private untrack = () => {};
  private era: number | undefined;

  constructor(
    private element: HTMLElement,
    private options: MemoryOptions = {},
  ) {
    // A framework mounting it must never be handed an error: it would take its whole tree down
    attempt(() => this.start());
    if (isDev || debugging(element)) attempt(() => this.check());
  }

  private start() {
    const { element, options } = this;
    rejoin(element);
    this.key = options.id ?? autoKey(element);
    if (options.remember === false) {
      if (this.key) forgetShape(this.key);
      return;
    }

    if (this.key) {
      this.untrack = trackShape(this.key, {
        save: () => this.save(),
        stop: () => this.stop(),
      });
    }
    // Once, after any forget in another tab is heard: what's shown now stays of its era
    this.era ??= shapeEra();
    readTogether(() => this.save());

    this.mutations = new MutationObserver((records) => {
      if (changesSkeleton(element, records)) this.schedule();
    });
    this.mutations.observe(element, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    // None in jsdom, which has no layout to follow
    this.resize =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            // Its first report is of the size just saved
            if (this.measure() !== this.size) this.schedule();
          });
    this.resize?.observe(element);
    element.addEventListener("load", this.schedule, true);
  }

  private stop() {
    clearTimeout(this.timer);
    this.mutations?.disconnect();
    this.resize?.disconnect();
    this.element.removeEventListener("load", this.schedule, true);
    this.untrack();
    this.key = null;
  }

  /** Follows a new `id` or `remember`, once what they belong to is on screen. */
  update(options: MemoryOptions) {
    const { id, remember } = this.options;
    if (options.id === id && options.remember === remember) return;
    const { key } = this;
    this.stop();
    abandonShape(this.element);
    // Its markup may have changed with them, and with it the key it was stored under
    if (options.remember === false && key && options.id === id)
      forgetShape(key);
    this.options = options;
    attempt(() => this.start());
  }

  private schedule = () => {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.save(), SAVE_DELAY);
  };

  private measure() {
    return `${this.element.offsetWidth} ${this.element.offsetHeight}`;
  }

  save(remember = rememberShape) {
    clearTimeout(this.timer);
    if (
      this.options.remember !== false &&
      this.era === shapeEra() &&
      this.key &&
      this.element.isConnected &&
      this.element.offsetHeight
    ) {
      const { key, element } = this;
      this.size = this.measure();
      attempt(() => remember(key, element));
    }
  }

  private check() {
    const { key } = this;
    const { data, id, rendered, sample } = this.options;
    const name = id ? `<Skeleton id="${id}">` : "<Skeleton>";

    const reveal = this.element.closest(`[${ATTR_REVEAL}]`);
    const before = takeLoadingSize(reveal);
    // Shown without a skeleton first, so nothing was guessed and nothing could move
    if (!before) return;

    if (before.guessed && rendered && !sample && data != null) {
      warnOnce(
        `sample:${key}`,
        `${name} has no \`sample\`, so a first load guesses its shape${id ? "" : " and it can't be remembered"}. Pass this to make it exact:\n  sample={${JSON.stringify(sampleFrom(data))}}`,
      );
    }

    // Unsized images settle late; compare once they have
    const images = [...this.element.querySelectorAll("img")].filter(
      (image) => !image.complete,
    );
    Promise.all(
      images.map(
        (image) =>
          new Promise((resolve) => {
            image.addEventListener("load", resolve, { once: true });
            image.addEventListener("error", resolve, { once: true });
          }),
      ),
    ).then(() => {
      // Gone before it settled: a detached element measures nothing
      if (!this.element.isConnected) return;
      const width = this.element.offsetWidth;
      const height = this.element.offsetHeight;
      reportReveal(reveal, {
        width: width - before.width,
        height: height - before.height,
      });
      if (
        Math.abs(width - before.width) <= 1 &&
        Math.abs(height - before.height) <= 1
      ) {
        return;
      }
      // Flat in the skeleton, tall now: nothing sized them before they loaded
      const unsized = [...this.element.querySelectorAll("img")]
        .filter(
          (image, i) =>
            (before.images[i] ?? 0) < 1 &&
            image.getBoundingClientRect().height >= 1,
        )
        .map((image) => image.currentSrc.split("/").pop() || "an image");
      if (unsized.length) {
        warnOnce(
          `unsized:${key}`,
          `${name}'s skeleton had no room for ${unsized.length === 1 ? "an image" : `${unsized.length} images`} (${unsized.slice(0, 3).join(", ")}${unsized.length > 3 ? ", …" : ""}), so the layout jumped when they loaded. Give each \`width\` and \`height\` attributes, or an \`aspect-ratio\`, so its space is known before it loads.`,
        );
        return;
      }
      warnOnce(
        `jump:${key}`,
        before.guessed
          ? `${name}'s skeleton was ${before.width}×${before.height}px but its content is ${width}×${height}px, so the layout jumped on reveal. ${rendered ? "Pass `sample` data shaped like the real thing" : "Pass an `id` so its shape is remembered"}, and give images a size.`
          : `${name}'s skeleton was drawn from the data on screen (${before.width}×${before.height}px), but the new data is ${width}×${height}px, so the layout jumped on reveal. When new data adds to what's shown — another page of a list — give the addition a reveal of its own.`,
      );
    });
  }

  destroy() {
    this.save(keepShape);
    abandonShape(this.element);
    this.stop();
  }
}
