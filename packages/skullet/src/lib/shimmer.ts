import { ATTR_LIGHT, ATTR_RECT, BASE, DURATIONS, HIGHLIGHT } from "./constants";
import type { SkulletAnimation, SkulletSpeed } from "./theme";
import { animationsOf, prefersReducedMotion } from "./motion";
import type { SkeletonRect } from "./measure";
import { silhouetteOf, svgNode } from "./silhouette";
import { watchTheme } from "./watch";

const SWEEP = 0.7; // of a duration a sweep takes at the reference width — sweeps run back to back, so this sets the pace
const REFERENCE_WIDTH = 1280; // A shimmer's duration is one loop across this; any other width keeps its pace
const MAX_BAND = 320; // The highlight's width, so it doesn't grow heavier on a wide screen
const PERIOD = 800; // px across the slant from one band to the next — fixed, so they pass as often on any width
const PULSE_LOW = 0.45; // opacity at the bottom of a pulse
const ICON = 32; // px: up to this size a shape lights up whole as the band passes, too small to show which side it reached first
const REAP_EVERY = 1000; // ms between checks for looping elements that have left the document

const ANIMATIONS: readonly SkulletAnimation[] = [
  "shimmer",
  "group-shimmer",
  "pulse",
  "none",
];

export type Motion = { animation: SkulletAnimation; duration: number };

/** The animation an element inherits from the theme: `--skullet-animation` and `--skullet-speed`. */
export function motionOf(element: Element): Motion {
  const style = getComputedStyle(element);
  const read = <T extends string>(
    name: string,
    allowed: readonly T[],
    fallback: T,
  ): T => {
    const value = style.getPropertyValue(name).trim() as T;
    return allowed.includes(value) ? value : fallback;
  };
  const animation = read("--skullet-animation", ANIMATIONS, "shimmer");
  const speed = read<SkulletSpeed>("--skullet-speed", ["slow", "fast"], "slow");
  return {
    animation,
    duration: DURATIONS[animation === "pulse" ? "pulse" : "shimmer"][speed],
  };
}

type Span = { left: number; top: number; width: number; height: number };

const SLANT = 20; // degrees from vertical: the highlight is a diagonal, top right to bottom left
const SIN = Math.sin((SLANT * Math.PI) / 180);
const COS = Math.cos((SLANT * Math.PI) / 180);
export const SLANT_TAN = SIN / COS;
export const SLANT_COS = COS;
export const SLANT_ANGLE = `${90 + SLANT}deg`;
export const PEAK = 0.85; // Where across the band the highlight is brightest: 0 → PEAK eases up, PEAK → 1 eases down — later is a harder leading edge
export const STEPS = 12; // stops per ramp — enough for an eased curve to read as one, with no banding

// Every gradient ramps on this (a scrim), so no stop shows as a hard line
export const ease = (t: number) => (1 - Math.cos(Math.PI * t)) / 2;

// Each stop's place across the band and how much of the highlight it shows
const STOPS: [at: number, alpha: number][] = [
  ...Array.from({ length: STEPS + 1 }, (_, i): [number, number] => [
    (i / STEPS) * PEAK,
    ease(i / STEPS),
  ]),
  ...Array.from({ length: STEPS }, (_, i): [number, number] => [
    PEAK + ((i + 1) / STEPS) * (1 - PEAK),
    ease(1 - (i + 1) / STEPS),
  ]),
];

// Each stop's px from the start of a band, to the start of the next
const stopsOf = (band: number): [px: number, alpha: number][] => [
  ...STOPS.map(([at, alpha]): [number, number] => [at * band, alpha]),
  [PERIOD, 0],
];

// How lit a point is as the stream passes over it, last stop first
const passing = (band: number): Keyframe[] =>
  stopsOf(band)
    .reverse()
    .map(([px, opacity]) => ({ offset: 1 - px / PERIOD, opacity }));

const highlight = (alpha: number) =>
  `color-mix(in srgb, ${HIGHLIGHT} ${(alpha * 100).toFixed(1)}%, transparent)`;

const ACROSS = PERIOD / COS; // The same distance along the page

/** Highlights `PERIOD` apart, in px from the element's corner. */
const highlights = (band: number) =>
  // In srgb by name: Firefox misplaces the stops of mixed colours left to its default
  `repeating-linear-gradient(${SLANT_ANGLE} in srgb, ${stopsOf(band)
    .map(([px, alpha]) => `${highlight(alpha)} ${px.toFixed(2)}px`)
    .join(", ")})`;

// Browsers run an infinite animation after its element is removed, pinning the detached tree to the timeline
const loops = new Map<Element, Animation>();
let reaper: ReturnType<typeof setTimeout> | undefined;

function reap() {
  for (const [element, animation] of loops) {
    if (element.isConnected) continue;
    animation.cancel();
    loops.delete(element);
    // So a skeleton put back in the document is redrawn with its motion
    element.closest("[data-motion]")?.removeAttribute("data-motion");
  }
  reaper = loops.size ? setTimeout(reap, REAP_EVERY) : undefined;
}

// On the document clock, until `element` leaves the document — a removal no wrapper can time, as bones shimmer through their fade-out
function loop(
  element: Element,
  keyframes: Keyframe[],
  duration: number,
  startTime = 0,
) {
  const animation = element.animate(keyframes, {
    duration,
    iterations: Infinity,
  });
  animation.startTime = startTime;
  loops.set(element, animation);
  reaper ??= setTimeout(reap, REAP_EVERY);
}

function stop(element: Element, animations: Animation[]) {
  for (const animation of animations) animation.cancel();
  loops.delete(element);
}

const pulse = (element: HTMLElement, duration: number) => () =>
  loop(
    element,
    [
      { opacity: 1, easing: "ease-in-out" },
      { opacity: PULSE_LOW, easing: "ease-in-out" },
      { opacity: 1 },
    ],
    duration,
  );

// On the page, not in the viewport: drawn at any scroll, every bone agrees on where the highlight is
const boxOf = (element: Element): Span => {
  const { left, top, width, height } = element.getBoundingClientRect();
  return {
    left: left + scrollX,
    top: Math.round(top + scrollY),
    width,
    height,
  };
};

const pageWidth = () => document.documentElement.clientWidth || innerWidth;

// The band sweeping `area`, and how far along the stream of them `box` sits
const streamOf = (box: Span, area: Span, motion: Motion) => ({
  band: Math.min(Math.max(area.width * 0.4, 80), MAX_BAND),
  // Further right, and lower down the slant, is further along it
  along: box.left - area.left + (box.top - area.top) * SLANT_TAN,
  // One pace on any screen, as a sweep across the reference width took
  pace: (motion.duration * SWEEP) / (REFERENCE_WIDTH + MAX_BAND),
});

const areaOf = (group: Span, page: number, { animation }: Motion): Span =>
  animation === "group-shimmer"
    ? group
    : { left: 0, top: 0, width: page, height: innerHeight };

const isStill = (element: Element, motion: Motion) =>
  prefersReducedMotion() ||
  typeof element.animate !== "function" ||
  motion.animation === "none";

// The highlights over `box`, in a child wider than it moved by transform: a moving background repaints every frame
function stream(box: Span, area: Span, motion: Motion) {
  const { band, along, pace } = streamOf(box, area, motion);
  // Placed by its edge, with no background-size: Chromium holds every tile in memory
  const before = ACROSS + (((along % ACROSS) + ACROSS) % ACROSS);
  return {
    css: `position:absolute;top:0;bottom:0;left:${-before}px;width:calc(100% + ${before}px);background-image:${highlights(band)}`,
    start: (element: HTMLElement) =>
      loop(
        element,
        [
          { transform: "translateX(0)" },
          { transform: `translateX(${ACROSS}px)` },
        ],
        ACROSS * pace,
      ),
  };
}

type Start = () => void;
/** Reads the page and returns its writes, which return the animations to start once every write is in. */
export type Draw = () => () => Start[];

/** Runs one of a batch: its error is reported as an uncaught one would be, and the rest carry on. */
export function attempt<T>(run: () => T): T | undefined {
  try {
    return run();
  } catch (error) {
    if (typeof reportError === "function") reportError(error);
    else {
      setTimeout(() => {
        throw error;
      });
    }
  }
}

/** Reads for every one, then writes for every one: a read after a write lays the page out again. */
export function drawTogether(draws: Draw[]) {
  const writes = draws.map(attempt);
  const starts = writes.flatMap((write) => (write && attempt(write)) ?? []);
  // Animating an element with no style yet works out the whole page's
  starts.forEach(attempt);
}

function prepare(element: HTMLElement): () => Start[] {
  const motion = motionOf(element);
  const box = boxOf(element);
  const area = areaOf(box, pageWidth(), motion);
  const still = isStill(element, motion);
  const running = animationsOf(element);
  const { position, isolation } = getComputedStyle(element);
  const unplaced = position === "static";
  const open = isolation !== "isolate";

  return () => {
    stop(element, running);
    const slot = document.createElement("slot");
    // In a shadow root, where no page style reaches it and no framework meets it
    const root = shadow(element);
    root.replaceChildren(slot);
    watchTheme(root, () => {
      const { animation, duration } = motionOf(element);
      if (animation !== motion.animation || duration !== motion.duration)
        shimmer(element);
    });
    if (still) return [];
    if (motion.animation === "pulse") return [pulse(element, motion.duration)];

    const { css, start } = stream(box, area, motion);
    const clip = document.createElement("div");
    // Under anything the box holds; isolated, so still over its own background
    clip.style.cssText =
      "position:absolute;inset:0;z-index:-1;overflow:hidden;border-radius:inherit;pointer-events:none";
    const light = document.createElement("div");
    light.style.cssText = css;
    clip.append(light);
    slot.after(clip);
    if (unplaced) element.style.position = "relative";
    if (open) element.style.isolation = "isolate";
    return [() => start(light)];
  };
}

const queued = new Set<HTMLElement>();

/** Lights `element` with its slice of the one sweep, from the next frame, along with every other box waiting on it. */
export function shimmer(element: HTMLElement) {
  if (!queued.size) requestAnimationFrame(flush);
  queued.add(element);
}

function flush() {
  const elements = [...queued].filter((element) => element.isConnected);
  queued.clear();
  drawTogether(elements.map((element) => () => prepare(element)));
}

let shapes = 0;

/** `shimmer` for a bone in the shape of an svg: masked inside an svg, as Safari takes no svg mask on an element. */
function shimmerShape(
  element: HTMLElement,
  outline: SVGElement,
  box: Span,
  area: Span,
  motion: Motion,
): Start | undefined {
  const id = `skullet-shape-${++shapes}`;
  const { width, height } = box;
  const size = { width, height };
  const mask = svgNode("mask", {
    id,
    maskUnits: "userSpaceOnUse",
    x: 0,
    y: 0,
    ...size,
  });
  mask.append(outline);
  const draw = (fill: string) => {
    const root = svgNode("svg", size);
    root.style.cssText = "position:absolute;inset:0;display:block";
    const drawn = svgNode("g", { mask: `url(#${id})` });
    const paint = svgNode("rect", size);
    paint.style.fill = fill;
    drawn.append(paint);
    root.append(drawn);
    return root;
  };
  const root = draw(BASE);
  root.prepend(mask);
  element.replaceChildren(root);

  if (isStill(element, motion)) return;
  if (motion.animation === "pulse") return pulse(element, motion.duration);

  const { band, along, pace } = streamOf(box, area, motion);

  if (Math.max(width, height) <= ICON) {
    const lit = draw(HIGHLIGHT);
    element.append(lit);
    const centre = along + width / 2 + (height / 2) * SLANT_TAN;
    // Offset here, not by iterationStart: Safari ignores that when fading, and lights every icon at once
    return () =>
      loop(
        lit,
        passing(band),
        ACROSS * pace,
        (centre % ACROSS) * pace - ACROSS * pace,
      );
  }

  const gradient = svgNode("linearGradient", {
    id: `${id}-light`,
    gradientUnits: "userSpaceOnUse",
    spreadMethod: "repeat",
    x1: 0,
    y1: 0,
    x2: PERIOD * COS,
    y2: PERIOD * SIN,
  });
  for (const [px, alpha] of stopsOf(band)) {
    const stop = svgNode("stop", { offset: px / PERIOD });
    stop.style.stopColor = highlight(alpha);
    gradient.append(stop);
  }
  const light = svgNode("rect", {
    x: -ACROSS,
    width: width + ACROSS * 2,
    height,
    fill: `url(#${id}-light)`,
  });
  root.prepend(gradient);
  root.querySelector("g[mask]")!.append(light);

  const start = -(((along % ACROSS) + ACROSS) % ACROSS);
  return () =>
    loop(
      light,
      [
        { transform: `translateX(${start}px)` },
        { transform: `translateX(${start + ACROSS}px)` },
      ],
      ACROSS * pace,
    );
}

/** ms per px of the band in `element`'s shimmer; null when it has no band. */
export function paceOf(element: Element): number | null {
  if (prefersReducedMotion()) return null;
  const motion = motionOf(element);
  if (motion.animation !== "shimmer" && motion.animation !== "group-shimmer")
    return null;
  return (motion.duration * SWEEP) / (REFERENCE_WIDTH + MAX_BAND);
}

// In a shadow root, so a framework hydrating `layer` never meets bones it didn't render
export const shadow = (layer: HTMLElement) =>
  layer.shadowRoot ?? layer.attachShadow({ mode: "open" });

const marked = (layer: Element, attribute: string): HTMLElement[] =>
  layer.shadowRoot
    ? [...layer.shadowRoot.querySelectorAll<HTMLElement>(`[${attribute}]`)]
    : [];

/** The rect elements drawn into `layer`. */
export const rectsOf = (layer: Element) => marked(layer, ATTR_RECT);

/** The highlights moving over the rects in `layer`, apart from them. */
export const lightsOf = (layer: Element) => marked(layer, ATTR_LIGHT);

// A radius in px or %, which is all a path can work out; any other unit is the browser's to resolve
function plainRadii(root: ShadowRoot, rects: SkeletonRect[]) {
  const plain = new Map<string, string>();
  let probe: HTMLElement | undefined;
  for (const { radius } of rects) {
    if (plain.has(radius) || /^[\d.\s/%px]*$/.test(radius)) continue;
    if (!probe) root.append((probe = document.createElement("div")));
    // Unrendered, so it resolves without laying the page out again
    probe.style.display = "none";
    probe.style.borderRadius = radius;
    plain.set(radius, getComputedStyle(probe).borderRadius);
  }
  probe?.remove();
  return (radius: string) => plain.get(radius) ?? radius;
}

// Where the browser paints an edge: on a whole device pixel, which a path isn't moved to
const snap = (value: number) =>
  Math.round(value * devicePixelRatio) / devicePixelRatio;

const round = (value: number) => Math.round(value * 100) / 100;

const corners = (list: string, size: number) => {
  const [a = "0", b = a, c = a, d = b] = list.trim().split(/\s+/);
  return [a, b, c, d].map(
    (value) =>
      (parseFloat(value) || 0) * (value.endsWith("%") ? size / 100 : 1),
  ) as [number, number, number, number];
};

// A rounded box as CSS draws it: corners that don't fit all scaled down together
function outlineOf(
  left: number,
  top: number,
  right: number,
  bottom: number,
  radius: string,
) {
  const width = right - left;
  const height = bottom - top;
  const [across, down = across] = radius.split("/") as [string, string?];
  const x = corners(across, width);
  const y = corners(down, height);
  const fit = Math.min(
    1,
    width / (x[0] + x[1]),
    width / (x[2] + x[3]),
    height / (y[0] + y[3]),
    height / (y[1] + y[2]),
  );
  const turn = (i: 0 | 1 | 2 | 3, toX: number, toY: number) =>
    `A${[x[i] * fit, y[i] * fit].map(round)} 0 0 1 ${[toX, toY].map(round)}`;
  return (
    `M${[left + x[0] * fit, top].map(round)}` +
    `H${round(right - x[1] * fit)}${turn(1, right, top + y[1] * fit)}` +
    `V${round(bottom - y[2] * fit)}${turn(2, right - x[2] * fit, bottom)}` +
    `H${round(left + x[3] * fit)}${turn(3, left, bottom - y[3] * fit)}` +
    `V${round(top + y[0] * fit)}${turn(0, left + x[0] * fit, top)}Z`
  );
}

// One highlight clipped to every bone: a moving layer for each costs more than repainting them past a few hundred
function light(
  root: ShadowRoot,
  old: HTMLElement | undefined,
  running: Animation[],
  rects: SkeletonRect[],
  radiusOf: (radius: string) => string,
  group: Span,
  area: Span,
  motion: Motion,
): Start | undefined {
  const edges = rects.map(({ x, y, width, height, radius }) => ({
    left: snap(group.left + x),
    top: snap(group.top + y),
    right: snap(group.left + x + width),
    bottom: snap(group.top + y + height),
    radius: radiusOf(radius),
  }));
  const left = Math.min(...edges.map((edge) => edge.left));
  const top = Math.min(...edges.map((edge) => edge.top));
  const box = {
    left,
    top,
    width: Math.max(...edges.map((edge) => edge.right)) - left,
    height: Math.max(...edges.map((edge) => edge.bottom)) - top,
  };
  const path = edges
    .map((edge) =>
      outlineOf(
        edge.left - left,
        edge.top - top,
        edge.right - left,
        edge.bottom - top,
        edge.radius,
      ),
    )
    .join("");

  let sheet = old;
  if (!sheet) {
    sheet = document.createElement("div");
    sheet.setAttribute(ATTR_LIGHT, "");
    sheet.append(document.createElement("div"));
    root.append(sheet);
  }
  // Its overflow hidden too: a clip-path hides what's past it but still lets the page scroll there
  sheet.style.cssText = `position:absolute;overflow:hidden;pointer-events:none;left:${left - group.left}px;top:${top - group.top}px;width:${box.width}px;height:${box.height}px;clip-path:path("${path}")`;

  const { css, start } = stream(
    { ...box, top: group.top + round(top - group.top) },
    area,
    motion,
  );
  const key = `${css}|${motion.duration}`;
  if (sheet.dataset.motion === key) return;
  const moving = sheet.firstElementChild as HTMLElement;
  sheet.dataset.motion = key;
  stop(moving, running);
  moving.style.cssText = css;
  return () => start(moving);
}

/** Draws `rects` into `layer`, reusing the elements already there. */
export const drawSkeleton = (layer: HTMLElement, rects: SkeletonRect[]) =>
  drawTogether([() => prepareSkeleton(layer, rects)]);

/** `drawSkeleton` in two, for `drawTogether`: reads, and returns its writes. */
export function prepareSkeleton(
  layer: HTMLElement,
  rects: SkeletonRect[],
): () => Start[] {
  const root = shadow(layer);
  const bones = rectsOf(layer);
  const [sheet] = lightsOf(layer);
  const group = boxOf(layer);
  const page = pageWidth();
  const motion = motionOf(layer);
  const area = areaOf(group, page, motion);
  const still = isStill(layer, motion);
  const pulsing = !still && motion.animation === "pulse";
  const outlines = rects.map(
    ({ shape }, index) => shape && silhouetteOf(shape, `skullet-cut-${index}`),
  );
  const running = bones.map(animationsOf);
  const lit = sheet ? animationsOf(sheet.firstElementChild!) : [];
  const radiusOf = plainRadii(root, rects);

  return () => {
    const starts: (Start | undefined)[] = [];
    rects.forEach((part, index) => {
      let element = bones[index];
      if (!element) {
        element = document.createElement("div");
        element.setAttribute(ATTR_RECT, "");
        // Inline: no page stylesheet reaches into the shadow root
        element.style.cssText = `position:absolute;display:block;pointer-events:none`;
        root.insertBefore(element, sheet ?? null);
      }

      Object.assign(element.style, {
        left: `${part.x}px`,
        top: `${part.y}px`,
        width: `${part.width}px`,
        height: `${part.height}px`,
        borderRadius: part.radius,
      });

      // Redrawn only when its shape changes, or for a shape's light its place, group, the page's width or the motion
      const outline = outlines[index];
      const key = outline
        ? `${outline.outerHTML}|${Math.round(group.left + part.x)}|${Math.round(part.y)}|${Math.round(part.height)}|${Math.round(group.left)}|${group.top}|${Math.round(group.width)}|${Math.round(group.height)}|${page}|${motion.animation}|${motion.duration}`
        : pulsing
          ? `pulse|${motion.duration}`
          : "still";
      if (element.dataset.motion === key) return;
      element.dataset.motion = key;
      stop(element, running[index] ?? []);
      element.style.backgroundColor = outline ? "transparent" : BASE;
      element.style.overflow = outline ? "hidden" : "";
      if (outline) {
        const { width, height } = part;
        const box = {
          left: group.left + part.x,
          top: group.top + part.y,
          width,
          height,
        };
        starts.push(shimmerShape(element, outline, box, area, motion));
      } else {
        element.replaceChildren();
        if (pulsing) starts.push(pulse(element, motion.duration));
      }
    });
    for (const extra of bones.slice(rects.length)) extra.remove();

    const bars = rects.filter((_, index) => !outlines[index]);
    if (still || pulsing || !bars.length) sheet?.remove();
    else
      starts.push(light(root, sheet, lit, bars, radiusOf, group, area, motion));
    return starts.filter((start) => start !== undefined);
  };
}
