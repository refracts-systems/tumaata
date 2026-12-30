import { ATTR_LAYER, ATTR_GHOST, BOOT, GHOSTED, UNCOVER } from "./constants";
import { measureSkeleton } from "./measure";
import { native } from "./native";
import { type Draw, drawTogether, prepareSkeleton, shadow } from "./shimmer";

/*
 * Inlined after a server-rendered skeleton (see build-inline.mjs). It measures in its
 * ResizeObserver's first callback, after layout and before paint, so the first paint
 * already shows the skeleton. It touches nothing a framework will hydrate: the skeleton
 * lives in a shadow root. Sent once a page where a provider can tell; the skeletons after
 * it carry a stub that calls the `boot` this leaves on window, or queues until it lands.
 */

type Root = HTMLElement & { [GHOSTED]?: boolean; [UNCOVER]?: () => void };

// Each served skeleton's draw, until Ghost takes over
const served = new WeakMap<Element, Draw>();

// What hides each covered box, by skeleton, until Ghost marks its own
const covers = new Map<Element, Map<Element, Animation>>();

// An animation, as hydration would see an attribute, and a selector for each is tested against the whole page
function cover(root: Element, covered?: Set<Element>) {
  const held = covers.get(root) ?? new Map<Element, Animation>();
  for (const [element, animation] of held) {
    if (covered?.has(element)) continue;
    animation.cancel();
    held.delete(element);
  }
  for (const element of covered ?? []) {
    if (held.has(element)) continue;
    held.set(
      element,
      native(element).animate(
        { visibility: ["hidden", "hidden"] },
        { fill: "forwards" },
      ),
    );
  }
  if (held.size) covers.set(root, held);
  else covers.delete(root);
}

// A page's own `visibility: visible !important` beats an animation; opacity is slower, so only there
function insist(roots: Element[]) {
  const shown = roots
    .flatMap((root) => [...(covers.get(root) ?? [])])
    .filter(([element]) => getComputedStyle(element).visibility !== "hidden");
  for (const [, { effect }] of shown) {
    (effect as KeyframeEffect).setKeyframes({ opacity: ["0", "0"] });
  }
}

const leaving = new Set<Element>();

function uncover() {
  // Under a page's `transition: all`, Safari fades Ghost's mark in, showing the chip meanwhile
  for (const animation of document.getAnimations()) {
    const { target } = animation.effect as KeyframeEffect;
    if (
      (animation as CSSTransition).transitionProperty === "visibility" &&
      [...leaving].some((root) => covers.get(root)?.has(target!))
    ) {
      animation.finish();
    }
  }
  for (const root of leaving) cover(root);
  leaving.clear();
}

function draw(roots: Element[]) {
  drawTogether([
    ...roots.flatMap((root) => served.get(root) ?? []),
    () => () => [() => insist(roots)],
  ]);
  // Asked only now: laying out is what starts a font loading, and `ready` may have resolved before
  if (document.fonts?.status === "loading") {
    document.fonts.ready.then(() => draw(roots));
  }
}

// Measures in the first callback, after layout and before paint, every skeleton in that frame at once
const observer = new ResizeObserver((entries) =>
  draw(entries.map(({ target }) => target)),
);

function boot(script: Element | null) {
  const root = script?.previousElementSibling as Root | null | undefined;
  const ghost = root?.querySelector<HTMLElement>(`:scope > [${ATTR_GHOST}]`);
  const layer = root?.querySelector<HTMLElement>(`:scope > [${ATTR_LAYER}]`);
  if (!root || !ghost || !layer) return;

  root[UNCOVER] = () => {
    if (!covers.has(root)) return;
    if (!leaving.size) queueMicrotask(uncover);
    leaving.add(root);
  };
  shadow(layer);
  served.set(root, () => {
    if (!layer.isConnected || root[GHOSTED]) {
      served.delete(root);
      observer.unobserve(root);
      // Ghost drops the cover when it takes over; a skeleton gone before then has nothing else to drop it
      cover(root);
      return () => [];
    }
    // Streamed HTML is parsed into a hidden container first; a hidden skeleton can also leave with no callback
    if (!ghost.getClientRects().length) {
      cover(root);
      return () => [];
    }
    let covered = new Set<Element>();
    const rects = measureSkeleton(ghost, layer, {
      mark: false,
      onCovered: (found) => (covered = found),
    });
    const write = prepareSkeleton(layer, rects);
    return () => {
      const starts = write();
      // Only under bones that were drawn
      return [...starts, () => cover(root, covered)];
    };
  });
  observer.observe(root);
}

const host = self as unknown as Record<symbol, unknown>;
const key = Symbol.for(BOOT);
const before = host[key];
if (typeof before === "function") {
  // Sent with every skeleton where there's no provider: the first draws them all
  before(document.currentScript);
} else {
  host[key] = boot;
  if (Array.isArray(before)) before.forEach(boot);
  boot(document.currentScript);
}
