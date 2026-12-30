import {
  ATTR_APART,
  ATTR_RECT,
  ATTR_LAYER,
  ATTR_EXITING,
  ATTR_GHOST,
  ATTR_LOADING,
  ATTR_OWN,
  ATTR_PANE,
  ATTR_SNAPSHOT,
  BASE,
  FADE_DURATION,
  RESIZE_DURATION,
} from "./constants";
import { imageReady, pendingImages } from "./images";
import { animationsOf, canAnimate, prefersReducedMotion } from "./motion";
import { warnOnce } from "./dev";
import { native } from "./native";
import {
  planReveal,
  pieces,
  type Plan,
  type RevealMode,
  type RevealSpec,
  type SequencePlan,
  type WipePane,
  type WipePlan,
} from "./plan";
import { revealSpec } from "./reveals";
import {
  attempt,
  drawTogether,
  lightsOf,
  rectsOf,
  shimmer,
  type Draw,
} from "./shimmer";

export { prefersReducedMotion };

const noop = () => {};

const settle = (animation: Animation) => animation.finished.then(noop, noop);

// How a reveal's incoming pane decided to arrive, for its outgoing pane to match
type Arrival = Plan | { kind: "skeleton"; hold: number };
const plans = new WeakMap<Element, Arrival>();

function appear(
  element: Element,
  delay = 0,
  duration = FADE_DURATION,
  from = 0,
  enter?: Keyframe,
) {
  if (prefersReducedMotion()) return Promise.resolve();
  return settle(
    native(element).animate([{ ...enter, opacity: from }, { opacity: 1 }], {
      duration,
      delay,
      easing: "ease",
      fill: "backwards",
    }),
  );
}

// The bones layer, or the ghost a skeleton is drawn from — vanilla adds its layer a moment later
const isSkeleton = (element: Element) =>
  !!element.querySelector(
    `[${ATTR_LAYER}], [${ATTR_GHOST}], :scope > [${ATTR_OWN}]`,
  );

const NEAR = 2; // px: how far an image may stand from its bone on any side

const sameBox = (a: DOMRect, b: DOMRect) =>
  Math.abs(a.left - b.left) < NEAR &&
  Math.abs(a.top - b.top) < NEAR &&
  Math.abs(a.width - b.width) < NEAR &&
  Math.abs(a.height - b.height) < NEAR;

/** Looks up the first of `bones` standing where a rect does, in a grid of their corners. */
function boneFinder(bones: HTMLElement[]) {
  type Placed = { bone: HTMLElement; box: DOMRect; index: number };
  const grid = new Map<string, Placed[]>();
  const cell = (value: number) => Math.floor(value / NEAR);
  bones.forEach((bone, index) => {
    const box = bone.getBoundingClientRect();
    const key = `${cell(box.left)},${cell(box.top)}`;
    const placed = grid.get(key);
    if (placed) placed.push({ bone, box, index });
    else grid.set(key, [{ bone, box, index }]);
  });
  return (rect: DOMRect) => {
    let found: Placed | undefined;
    for (const x of [-1, 0, 1]) {
      for (const y of [-1, 0, 1]) {
        const key = `${cell(rect.left) + x},${cell(rect.top) + y}`;
        const match = grid.get(key)?.find(({ box }) => sameBox(box, rect));
        if (match && !(found && found.index < match.index)) found = match;
      }
    }
    return found;
  };
}

// Bones standing in for images still loading, by reveal
const standIns = new WeakMap<Element, Set<HTMLElement>>();

function clearStandIns(root: Element) {
  for (const stand of standIns.get(root) ?? []) stand.remove();
  standIns.delete(root);
}

const otherPanes = (element: Element, root: Element) =>
  [...root.children].filter(
    (pane) => pane !== element && pane.hasAttribute(ATTR_PANE),
  );

// Each image still loading stays hidden behind a bone of its own until it's ready, so nothing else waits on it
function holdImages(element: HTMLElement, root: HTMLElement) {
  if (!element.isConnected || !otherPanes(element, root).some(isSkeleton)) {
    return noop;
  }
  const images = pendingImages(element);
  if (!images.length) return noop;

  const origin = root.getBoundingClientRect();
  const boneAt = boneFinder(
    [
      ...root.querySelectorAll(`:scope > [${ATTR_EXITING}] [${ATTR_LAYER}]`),
    ].flatMap(rectsOf),
  );
  const placed = images.map((image) => {
    const rect = image.getBoundingClientRect();
    // Its bone in the skeleton, which the stand-in takes over exactly
    const { bone, box } = boneAt(rect) ?? { bone: undefined, box: rect };
    const radius =
      bone?.style.borderRadius || getComputedStyle(image).borderRadius;
    return { image, bone, box, radius };
  });
  const { clientLeft, clientTop } = root;

  return () => {
    const stands = standIns.get(root) ?? new Set<HTMLElement>();
    standIns.set(root, stands);
    for (const { image, bone, box, radius } of placed) {
      const stand = document.createElement("div");
      stand.setAttribute(ATTR_RECT, "");
      Object.assign(stand.style, {
        position: "absolute",
        left: `${box.left - origin.left - clientLeft}px`,
        top: `${box.top - origin.top - clientTop}px`,
        width: `${box.width}px`,
        height: `${box.height}px`,
        borderRadius: radius,
        backgroundColor: BASE,
        backgroundRepeat: "no-repeat",
        pointerEvents: "none",
      });
      root.append(stand);
      stands.add(stand);
      if (bone) bone.style.visibility = "hidden";
      shimmer(stand);

      imageReady(image).then(() => {
        if (!stands.has(stand)) return;
        stands.delete(stand);
        image.style.opacity = "";
        appear(image);
        if (prefersReducedMotion()) return stand.remove();
        settle(
          stand.animate([{ opacity: 1 }, { opacity: 0 }], {
            duration: FADE_DURATION,
            easing: "ease",
            fill: "forwards",
          }),
        ).then(() => stand.remove());
      });
      // Last, so an image is never hidden with nothing set to show it
      image.style.opacity = "0";
    }
  };
}

function sequenceIn(element: HTMLElement, plan: SequencePlan) {
  if (prefersReducedMotion()) return () => Promise.resolve();
  const timed = pieces(element).map(
    (piece) => [piece, plan.pieceDelay(piece)] as const,
  );
  return () =>
    Promise.all(
      timed.map(([piece, delay]) => {
        if (delay === null) return;
        return appear(piece, delay, plan.duration, 0, plan.enter);
      }),
    ).then(noop);
}

// Content arriving at once: anything still on its way out goes now too
function clearExiting(root: Element) {
  for (const pane of root.querySelectorAll<HTMLElement>(
    `:scope > [${ATTR_EXITING}]`,
  )) {
    for (const animation of animationsOf(pane)) animation.finish();
    pane.style.opacity = "0";
  }
}

// Content still fading out as content lands again — what the new pane takes over from, so the two never dip together
function takeOver(root: Element) {
  const panes = [
    ...root.querySelectorAll<HTMLElement>(`:scope > [${ATTR_EXITING}]`),
  ].filter((pane) => !isSkeleton(pane));
  return {
    from: Math.max(
      0,
      ...panes.map((pane) => parseFloat(getComputedStyle(pane).opacity) || 0),
    ),
    clear() {
      for (const pane of panes) {
        for (const animation of animationsOf(pane)) animation.finish();
        pane.style.opacity = "0";
      }
    },
  };
}

type Move = { write?: () => void; start: () => Promise<void> | void };

/** One pane's part of a landing. If it fails, `failed` leaves the reveal as it would have ended, and `done` is still told. */
function drawOf(
  read: () => Move,
  failed: () => void,
  done: (moved?: Promise<void> | void) => void,
): Draw {
  const safely =
    <T>(run: () => T) =>
    () => {
      try {
        return run();
      } catch (error) {
        failed();
        done();
        throw error;
      }
    };
  return safely(() => {
    const { write, start } = read();
    return safely(() => {
      write?.();
      return [safely(() => done(start()))];
    });
  });
}

type Leaving = { parent: HTMLElement | null; box: PaneBox; draw: Draw };

const landings = new Map<HTMLElement, { draw: Draw; drop: () => void }>();
const departures = new Set<Leaving>();
const reads = new Set<() => void>();
let waiting = 0; // Microtasks to come: the last lands them all, once everything landing has run

function landTogether() {
  waiting++;
  queueMicrotask(() => {
    if (--waiting) return;
    const arriving = [...landings.values()];
    const leaving = [...departures];
    const saves = [...reads].map((read) => () => {
      read();
      return () => [];
    });
    landings.clear();
    departures.clear();
    reads.clear();
    ahead.clear();
    reach = 1;
    popped = false;
    drawTogether([
      ...arriving.map(({ draw }) => draw),
      ...saves,
      // Once every plan is made, as both go by them
      () => resizeTogether(leaving),
      ...leaving.map(({ draw }) => draw),
    ]);
  });
}

/** Runs `read` with the reads of the reveals landing now, or at once when there are none. */
export function readTogether(read: () => void) {
  if (waiting) reads.add(read);
  else read();
}

/** Brings a pane in: a skeleton after the reveal's `hold`, content as `reveal` plans; `initial` has nothing to replace. */
export function fadeIn(
  element: HTMLElement,
  reveal: RevealMode = "smart",
  { initial = false } = {},
): Promise<void> {
  let arriving = arrivals.get(element);
  if (!arriving) {
    arriving = arrive(element, reveal, initial);
    arrivals.set(element, arriving);
  }
  return arriving;
}

// One arrival per pane: StrictMode mounts twice, and a second plan would part from the first, which the outgoing pane already matched
const arrivals = new WeakMap<HTMLElement, Promise<void>>();

function arrive(
  element: HTMLElement,
  reveal: RevealMode,
  initial: boolean,
): Promise<void> {
  const root = element.parentElement;
  const spec = revealSpec(reveal);

  if (isSkeleton(element)) {
    if (root) clearStandIns(root);
    const hold = Math.max(spec.hold ?? 0, 0);
    if (!hold) {
      if (root) plans.delete(root);
      return initial ? Promise.resolve() : appear(element);
    }
    if (root) plans.set(root, { kind: "skeleton", hold });
    // A reveal's first skeleton has nothing on screen to hold back for — held, it would only be a blank
    if (initial) return Promise.resolve();
    return appear(element, hold);
  }
  if (initial || !root) return Promise.resolve();

  return new Promise((resolve) => {
    const draw = drawOf(
      () => land(element, root, spec),
      () => plans.delete(root),
      resolve,
    );
    // Alone, it's planned as it lands: Suspense brings its copy of the fallback a moment later
    const write = !otherPanes(element, root).length && attempt(draw);
    landings.set(element, {
      draw: write === false ? draw : () => write ?? (() => []),
      drop: resolve,
    });
    landTogether();
  });
}

function land(element: HTMLElement, root: HTMLElement, spec: RevealSpec): Move {
  const { from, clear } = takeOver(root);
  if (from > 0.01) {
    const duration = FADE_DURATION * (1 - from);
    plans.set(root, { kind: "together", delay: 0, duration });
    return { write: clear, start: () => appear(element, 0, duration, from) };
  }

  const hold = holdImages(element, root);

  const plan = planReveal(element, root, spec, (key) =>
    warnOnce(
      `enter:${key}`,
      `\`enter\` can't set \`${key}\`: only properties that change nothing's layout animate, so the reveal never moves the page.`,
    ),
  );
  plans.set(root, plan);
  const write = () => {
    clear();
    hold();
    if (plan.kind === "instant") clearExiting(root);
  };
  if (plan.kind === "instant") return { write, start: noop };
  if (plan.kind === "sequence") {
    return { write, start: sequenceIn(element, plan) };
  }
  if (plan.kind === "wipe") return { write, start: wipe(element, plan, true) };
  return {
    write,
    start: () => appear(element, plan.delay, plan.duration, 0, plan.enter),
  };
}

/** Where a pane stands within its reveal — what it's pinned to when it pops out. */
export type PaneBox = {
  top: number;
  left: number;
  width: number;
  height: number;
  /** Undoes the margin its content had let out above it, which it holds in once out of flow. */
  lead: number;
  opacity: number;
};

/** The top margins of `parent`'s first boxes that meet at `top`, into `margins`; whether a box ended the run. */
function meeting(parent: Element, top: number, margins: number[]): boolean {
  for (const node of native(parent).childNodes) {
    const { nodeType, textContent } = native(node);
    if (nodeType === Node.TEXT_NODE && textContent?.trim()) return true;
    if (nodeType !== Node.ELEMENT_NODE) continue;
    const element = node as Element;
    const { display, position, float, marginTop, marginBottom } =
      getComputedStyle(element);
    if (display === "none" || float !== "none") continue;
    if (position === "absolute" || position === "fixed") continue;
    if (display === "contents") {
      if (meeting(element, top, margins)) return true;
      continue;
    }
    if (/^(inline|table-)/.test(display)) return true;
    const rect = native(element).getBoundingClientRect();
    // Pushed down by its margin, or its parent's padding: held in already
    if (Math.abs(rect.top - top) > 0.1) return true;
    margins.push(parseFloat(marginTop) || 0);
    if (meeting(element, top, margins) || rect.height) return true;
    // Empty, so its margins meet each other and the next box's
    margins.push(parseFloat(marginBottom) || 0);
  }
  return false;
}

function leadOf(element: Element, top: number) {
  const margins = [0];
  meeting(element, top, margins);
  const up = Math.min(...margins);
  const down = Math.max(...margins);
  // Margins that meet come to the largest plus the most negative, so this one brings them to nothing
  return up + down < 0 ? -up : -down;
}

function measurePane(element: HTMLElement): PaneBox {
  // Fractional, not offset*: a width rounded down rewraps a shrink-to-fit pane's text as it leaves
  const rect = element.getBoundingClientRect();
  const parent = native(element.offsetParent ?? document.documentElement);
  const origin = parent.getBoundingClientRect();
  const opacity = parseFloat(getComputedStyle(element).opacity);
  return {
    top: rect.top - origin.top - parent.clientTop,
    left: rect.left - origin.left - parent.clientLeft,
    width: rect.width,
    height: rect.height,
    lead: leadOf(element, rect.top),
    opacity: Number.isNaN(opacity) ? 1 : opacity,
  };
}

const AHEAD = 16; // Times as many measured at each layout, so few lay out often and few are measured for nothing

const ahead = new Map<Element, PaneBox>();
let reach = 1;
let popped = false; // Since the last measure, so the next lays the page out again

// The skeletons up beside `element`, in the order a list lands
function nextUp(element: HTMLElement) {
  const root = element.getRootNode() as ParentNode;
  const up = [ATTR_LOADING, ATTR_OWN].map(
    (name) => `[${ATTR_PANE}]:not([${ATTR_EXITING}]) > [${name}]`,
  );
  const panes = [...root.querySelectorAll(up.join())].map(
    (skeleton) => skeleton.parentElement!,
  );
  const at = panes.indexOf(element);
  return [...panes.slice(at + 1), ...panes.slice(0, Math.max(at, 0)).reverse()];
}

/** Measures `element` for `fadeOut`: before its replacement is inserted, or scroll anchoring moves the page. */
export function boxOf(element: HTMLElement): PaneBox {
  const known = ahead.get(element);
  if (known) return known;
  const box = measurePane(element);
  // Wrappers that swap one reveal at a time lay the page out for each: measure those likely to follow now
  if (popped && isSkeleton(element)) {
    reach *= AHEAD;
    for (const pane of nextUp(element).slice(0, reach)) {
      if (!ahead.has(pane)) ahead.set(pane, measurePane(pane));
    }
  }
  popped = false;
  return box;
}

// Takes the element out of flow where it stands, so what replaces it lays out at once
function popOut(element: HTMLElement, box: PaneBox) {
  popped = true;
  Object.assign(element.style, {
    position: "absolute",
    top: `${box.top}px`,
    left: `${box.left}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
    margin: "0",
    boxSizing: "border-box",
    pointerEvents: "none",
  });
  element.style.setProperty("--skullet-lead", `${box.lead}px`);
  element.inert = true;
  element.setAttribute(ATTR_EXITING, "");
}

type Resize = { animation: Animation; overflow: string; boxSizing: string };

// A reveal's running resize, so the next starts from where it got to and restores the styles it found
const resizes = new WeakMap<HTMLElement, Resize>();

const leavesInstantly = (plan: Arrival | null | undefined) =>
  prefersReducedMotion() || plan?.kind === "instant";

// Every height shown is read before any running resize is cancelled, then every one to reach
function resizeTogether(panes: Leaving[]) {
  const boxes = new Map<HTMLElement, PaneBox>();
  for (const { parent, box } of panes) {
    // The first to leave is the one on screen
    if (!parent || boxes.has(parent)) continue;
    if (!leavesInstantly(plans.get(parent))) boxes.set(parent, box);
  }
  const shown = new Map<HTMLElement, number>();
  for (const root of boxes.keys()) {
    if (resizes.has(root)) shown.set(root, root.getBoundingClientRect().height);
  }
  for (const root of shown.keys()) resizes.get(root)!.animation.cancel();
  const writes = [...boxes].map(([root, box]) =>
    attempt(() => resize(root, box, shown.get(root))),
  );
  return () => writes.map((write) => () => write?.());
}

// Eases a reveal from the height the outgoing pane gave it to the incoming one's; the outgoing pane is already out of flow
function resize(root: HTMLElement, box: PaneBox, shown?: number) {
  const incoming = root.querySelector<HTMLElement>(
    `:scope > [${ATTR_PANE}]:not([${ATTR_EXITING}])`,
  );
  if (!incoming) return;
  const running = resizes.get(root);
  const to = root.getBoundingClientRect().height;
  const from =
    shown ?? to - incoming.getBoundingClientRect().height + box.height;
  if (Math.abs(from - to) < 0.5)
    return running && (() => restore(root, running));

  return () => {
    const { overflow, boxSizing } = running ?? root.style;
    Object.assign(root.style, { overflow: "clip", boxSizing: "border-box" });
    const animation = root.animate(
      [{ height: `${from}px` }, { height: `${to}px` }],
      { duration: RESIZE_DURATION, easing: "cubic-bezier(0.2, 0, 0, 1)" },
    );
    const current = { animation, overflow, boxSizing };
    resizes.set(root, current);
    settle(animation).then(() => {
      if (resizes.get(root) === current) restore(root, current);
    });
  };
}

function restore(root: HTMLElement, { overflow, boxSizing }: Resize) {
  resizes.delete(root);
  Object.assign(root.style, { overflow, boxSizing });
}

/** Resolves once `element` can be removed, leaving as the pane replacing it decides; its parent must be positioned. */
export function fadeOut(
  element: HTMLElement,
  box = boxOf(element),
): Promise<void> {
  for (const animation of animationsOf(element)) animation.cancel();
  clearMask(element);
  element.style.filter = "";

  const parent = element.parentElement;
  // Content moving on: the bones standing in for its images go with it
  if (parent && !isSkeleton(element)) clearStandIns(parent);
  popOut(element, box);
  // The content's own form has the same id, and fields elsewhere that name it would find this one first
  for (const form of element.querySelectorAll(
    `[${ATTR_LOADING}] form[id]:not([${ATTR_APART}])`,
  )) {
    native(form).removeAttribute("id");
  }

  const landing = landings.get(element);
  if (landing) {
    // Replaced before it was ever on screen
    landings.delete(element);
    element.style.opacity = "0";
    landing.drop();
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const draw = drawOf(
      () => leave(element, parent, box.opacity),
      () => (element.style.opacity = "0"),
      resolve,
    );
    departures.add({ parent, box, draw });
    landTogether();
  });
}

function leave(
  element: HTMLElement,
  parent: HTMLElement | null,
  from: number,
): Move {
  const fade = (delay: number, duration: number) => ({
    start() {
      if (!canAnimate()) {
        element.style.opacity = "0";
        return;
      }
      return settle(
        element.animate([{ opacity: from }, { opacity: 0 }], {
          duration: duration * from,
          delay,
          easing: "ease",
          fill: "forwards",
        }),
      );
    },
  });

  const plan = parent && plans.get(parent);
  // Content stays until the skeleton replacing it shows — which may be never
  if (plan?.kind === "skeleton") return fade(plan.hold, FADE_DURATION);
  if (leavesInstantly(plan)) {
    return { start: () => void (element.style.opacity = "0") };
  }
  if (plan?.kind === "sequence" && isSkeleton(element)) {
    return sequenceOut(element, plan);
  }
  if (plan?.kind === "wipe" && isSkeleton(element)) {
    return { start: wipe(element, plan, false) };
  }
  if (plan?.kind === "together") return fade(plan.delay, plan.duration);
  return fade(0, FADE_DURATION);
}

function sequenceOut(element: HTMLElement, plan: SequencePlan): Move {
  // The content's own surfaces arrive whole; only the bones go piece by piece
  const ghosts = element.querySelectorAll<HTMLElement>(
    `[${ATTR_GHOST}], [${ATTR_SNAPSHOT}]`,
  );
  // A skeleton the content draws itself sits in the ghost, but leaves like a bone
  const own = [
    ...element.querySelectorAll<HTMLElement>(`[${ATTR_GHOST}] [${ATTR_OWN}]`),
  ].filter((part) => !part.parentElement?.closest(`[${ATTR_OWN}]`));

  const layers = [...element.querySelectorAll(`[${ATTR_LAYER}]`)];
  const bones = [...layers.flatMap(rectsOf), ...own];
  const timed = bones.map(
    (bone) => [bone, plan.boneDelay(bone.getBoundingClientRect())] as const,
  );

  return {
    write() {
      for (const ghost of ghosts) ghost.style.visibility = "hidden";
      for (const part of own) part.style.visibility = "visible";
    },
    start() {
      // One over every bone, so it goes as the first ones do
      for (const light of layers.flatMap(lightsOf)) {
        light.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: plan.duration,
          easing: "ease",
          fill: "forwards",
        });
      }
      return Promise.all(
        timed.map(([bone, delay]) => {
          if (delay === null) {
            bone.style.opacity = "0";
            return;
          }
          return settle(
            bone.animate([{ opacity: 1 }, { opacity: 0 }], {
              duration: plan.duration,
              delay,
              easing: "ease",
              fill: "forwards",
            }),
          );
        }),
      ).then(noop);
    },
  };
}

const STALL = 100; // ms between frames that counts as frames dropping — the wipe gives way to a crossfade

// Running fronts, by pane — stopped when the pane's mask is cleared
const fronts = new WeakMap<HTMLElement, () => void>();

// Prefixed too: Safari before 15.4 masks with -webkit- only
function setMask(element: HTMLElement, image: string) {
  element.style.setProperty("mask-image", image);
  element.style.setProperty("-webkit-mask-image", image);
}

// The inverse of `image`: a full layer with `image` cut out of it
function setInverseMask(element: HTMLElement, image: string) {
  setMask(element, `linear-gradient(#000 0 0), ${image}`);
  // Prefixed first: WebKit aliases the two, and the later wins
  element.style.setProperty("-webkit-mask-composite", "xor");
  element.style.setProperty("mask-composite", "exclude");
}

function clearMask(element: HTMLElement) {
  fronts.get(element)?.();
  for (const property of [
    "mask-image",
    "-webkit-mask-image",
    "mask-composite",
    "-webkit-mask-composite",
  ]) {
    element.style.removeProperty(property);
  }
}

// A wipe across one pane on the plan's shared clock; the plainest mask, rewritten each frame, for Safari 18
function wipe(element: HTMLElement, plan: WipePlan, incoming: boolean) {
  const pane = { rect: element.getBoundingClientRect(), reveal: plan.reveal };
  return () => runWipe(element, plan, incoming, pane);
}

function runWipe(
  element: HTMLElement,
  plan: WipePlan,
  incoming: boolean,
  pane: WipePane,
): Promise<void> {
  const { mask, out } = plan.wipe;
  const draw = (at: number) => {
    if (incoming) setMask(element, mask(at, pane));
    else if (out) setMask(element, out(at, pane));
    else setInverseMask(element, mask(at, pane));
  };
  const progress = () => (performance.now() - plan.start) / plan.duration;
  if (progress() >= 1) {
    if (!incoming) element.style.opacity = "0";
    return Promise.resolve();
  }
  let undo: void | (() => void);
  if (incoming) {
    undo = plan.wipe.effect?.(element, { ...pane, progress });
    if (plan.enter) {
      element.animate([plan.enter, {}], {
        duration: plan.duration,
        delay: Math.max(plan.start - performance.now(), 0),
        easing: "ease",
        fill: "backwards",
      });
    }
  }

  // Resolves null once crossed, or with how far it got when frames dropped and the wipe gave way
  const run = new Promise<number | null>((resolve) => {
    let frame = 0;
    let last = performance.now();
    let at = 0;
    const tick = () => {
      const now = performance.now();
      if (now - last > STALL) plan.stalled = true;
      last = now;
      if (plan.stalled) return done(at);
      at = Math.min(Math.max(progress(), 0), 1);
      draw(at);
      if (at < 1) frame = requestAnimationFrame(tick);
      else done(null);
    };
    const done = (stalledAt: number | null = null) => {
      cancelAnimationFrame(frame);
      clearTimeout(deadline);
      fronts.delete(element);
      resolve(stalledAt);
    };
    // Frames can stop altogether, as in a hidden tab: the wipe still ends when its time is up
    const deadline = setTimeout(
      () => done(null),
      Math.max(plan.start + plan.duration - performance.now(), 0) + STALL,
    );
    fronts.set(element, done);
    tick();
  });

  return run.then((stalledAt) => {
    clearMask(element);
    if (stalledAt === null) {
      if (!incoming) element.style.opacity = "0";
      return;
    }
    // Still filtered, WebKit leaves the content undrawn while the skeleton fades out: a blank
    undo?.();
    // Frames dropped: the rest as a crossfade, from as far as the front got
    const rest = FADE_DURATION * (1 - stalledAt);
    if (incoming) return appear(element, 0, rest, stalledAt);
    return settle(
      element.animate([{ opacity: 1 - stalledAt }, { opacity: 0 }], {
        duration: rest,
        easing: "ease",
        fill: "forwards",
      }),
    ).then(() => {
      element.style.opacity = "0";
    });
  });
}
