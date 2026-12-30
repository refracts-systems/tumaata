import { textContext } from "./canvas";
import {
  ATTR_BLOCK,
  ATTR_COVERED,
  ATTR_IGNORE,
  ATTR_OWN,
  MEDIA_TAGS,
  TEXT_TAGS,
} from "./constants";
import { native } from "./native";
import type { Shape } from "./silhouette";

/** A box to draw, relative to the layer it was measured against. */
export type SkeletonRect = {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: string;
  /** Drawn as this rather than the whole box. */
  shape?: Shape;
};

type Rect = { left: number; right: number; top: number; bottom: number };

// Corner radii in px: top left, top right, bottom right, bottom left
type Corners = [number, number, number, number];

// Overflow a box hides, which a bone must not paint past, with the corners it rounds; null while nothing clips
type Clip = (Rect & { corners: Corners }) | null;

const intersect = (clip: Clip, rect: Rect): Rect =>
  clip
    ? {
        left: Math.max(clip.left, rect.left),
        right: Math.min(clip.right, rect.right),
        top: Math.max(clip.top, rect.top),
        bottom: Math.min(clip.bottom, rect.bottom),
      }
    : rect;

const cornersOf = (rect: Rect): [number, number][] => [
  [rect.left, rect.top],
  [rect.right, rect.top],
  [rect.right, rect.bottom],
  [rect.left, rect.bottom],
];

const near = (a: [number, number], b: [number, number]) =>
  Math.abs(a[0] - b[0]) < 1 && Math.abs(a[1] - b[1]) < 1;

function radiiOf(style: CSSStyleDeclaration, rect: Rect): Corners {
  const size = Math.min(rect.right - rect.left, rect.bottom - rect.top);
  const px = (value: string) =>
    value.endsWith("%")
      ? (parseFloat(value) / 100) * size
      : parseFloat(value) || 0;
  return [
    px(style.borderTopLeftRadius),
    px(style.borderTopRightRadius),
    px(style.borderBottomRightRadius),
    px(style.borderBottomLeftRadius),
  ];
}

// A clip within a clip: each corner rounds as whichever box's corner it is
function clipWithin(clip: Clip, rect: Rect, style: CSSStyleDeclaration): Clip {
  const box = intersect(clip, rect);
  const own = radiiOf(style, rect);
  const outer = clip ? cornersOf(clip) : [];
  const ownCorners = cornersOf(rect);
  const corners = cornersOf(box).map((corner, i) =>
    near(corner, ownCorners[i]!)
      ? own[i]!
      : clip && near(corner, outer[i]!)
        ? clip.corners[i]!
        : 0,
  ) as Corners;
  // Sides by name: a DOMRect's are getters, which spreading leaves behind
  const { left, right, top, bottom } = box;
  return { left, right, top, bottom, corners };
}

// A block in a rounded corner of what clips it is cut by that corner, so takes it
function roundedBy(
  clip: Clip,
  box: Rect,
  own: string,
  style: CSSStyleDeclaration,
) {
  if (!clip) return own;
  const clipCorners = cornersOf(clip);
  const touching = cornersOf(box).map(
    (corner, i) => clip.corners[i]! > 0 && near(corner, clipCorners[i]!),
  );
  if (!touching.some(Boolean)) return own;
  const mine = radiiOf(style, box);
  return touching
    .map((touches, i) =>
      touches ? Math.max(mine[i]!, clip.corners[i]!) : mine[i]!,
    )
    .map((r) => `${r}px`)
    .join(" ");
}

// Clipped to a sliver, it isn't seen: a visually hidden label, say, cut to a 1px box
const clipped = (rect: Rect, clip: Clip): Rect | null => {
  const box = intersect(clip, rect);
  return box.right - box.left >= 2 && box.bottom - box.top >= 2 ? box : null;
};

type Line = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  fontSize: number;
  /** Where the bar goes, by the typography rules — within the line's box. */
  barTop: number;
  barBottom: number;
  /** The theme's `--skullet-radius`, if it sets one. */
  radius: string;
  /** Which block of text it's a line of, counted from the top; 0 in a heading or label. */
  block: number;
};

/** The font line each line of text is drawn from. */
export type TextTop = "ascender" | "cap-height" | "x-height";
/** The font line each line of text is drawn down to. */
export type TextBottom = "baseline" | "descender";

export const DEFAULT_TEXT = {
  top: "ascender",
  bottom: "descender",
} as const satisfies { top: TextTop; bottom: TextBottom };

type Metrics = {
  ascent: number; // the font's own box, above and below the baseline
  descent: number;
  ascender: number; // ink of b, d, h, l
  capHeight: number;
  xHeight: number;
  descender: number; // ink of g, p, y
  digit: number; // how wide filler's characters are
  space: number;
};

const metricsByFont = new Map<string, Metrics | null>();
const unsettled = new Set<string>(); // read while a font was loading, so perhaps off its fallback

// A range has no layout in jsdom
const lineRects = (range: Range) => [...(range.getClientRects?.() ?? [])];

function metricsOf(style: CSSStyleDeclaration): Metrics | null {
  const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  if (metricsByFont.has(font)) return metricsByFont.get(font)!;

  const context = textContext();
  let metrics: Metrics | null = null;
  if (context) {
    context.font = font;
    const box = context.measureText("H");
    const up = (text: string) =>
      context!.measureText(text).actualBoundingBoxAscent;
    metrics = {
      ascent: box.fontBoundingBoxAscent,
      descent: box.fontBoundingBoxDescent,
      ascender: up("bdfhkl"),
      capHeight: box.actualBoundingBoxAscent,
      xHeight: up("xz"),
      descender: context.measureText("gjpqy").actualBoundingBoxDescent,
      digit: context.measureText("0").width,
      space: context.measureText(" ").width,
    };
  }
  metricsByFont.set(font, metrics);
  if (document.fonts?.status === "loading") unsettled.add(font);
  return metrics;
}

const px = (value: string) => parseFloat(value) || 0;

// How much of the room left goes before text, by how it's aligned
const roomBefore = (align: string) =>
  /center|middle/.test(align) ? 0.5 : /right|end|bottom/.test(align) ? 1 : 0;

// Filler in empty text is a pseudo-element, which no range reaches, so a block of it is wrapped here as the browser does
function fillerLines(element: Element, style: CSSStyleDeclaration): DOMRect[] {
  const rects = [...element.getClientRects()];
  const box = rects[0];
  if (style.display === "inline" || rects.length !== 1 || !box) return rects;
  const content = getComputedStyle(element, "::before").content;
  const metrics = metricsOf(style);
  if (!metrics || !/^"[0 ]+"$/.test(content)) return rects;

  const left = box.left + px(style.borderLeftWidth) + px(style.paddingLeft);
  const top = box.top + px(style.borderTopWidth) + px(style.paddingTop);
  const room =
    box.right - px(style.borderRightWidth) - px(style.paddingRight) - left;
  const height =
    box.bottom - px(style.borderBottomWidth) - px(style.paddingBottom) - top;
  const line = px(style.lineHeight) || metrics.ascent + metrics.descent;
  // Sized by hand to less than a line
  if (room <= 0 || height < line - 1) return rects;

  const spacing = px(style.letterSpacing);
  const space = metrics.space + spacing;
  const widths: number[] = [];
  for (const word of content.slice(1, -1).split(" ")) {
    const width = word.length * (metrics.digit + spacing);
    const last = widths.length - 1;
    if (last >= 0 && widths[last]! + space + width <= room + 0.05) {
      widths[last]! += space + width;
    } else {
      widths.push(width);
    }
  }
  // Cut short, by a clamp or by never wrapping, it fills the last line it shows
  const shown = Math.round(height / line);
  if (widths.length > shown) widths.splice(shown - 1, Infinity, room);

  const cell = style.display === "table-cell";
  const y =
    top +
    (cell ? roomBefore(style.verticalAlign) : 0) *
      (height - widths.length * line);
  const align =
    style.textAlign === "start" && style.direction === "rtl"
      ? "end"
      : style.textAlign;
  return widths.map((wide, i) => {
    const width = Math.min(wide, room);
    const x = left + roomBefore(align) * (room - width);
    return new DOMRect(x, y + i * line, width, line);
  });
}

const TOPS: Record<TextTop, keyof Metrics> = {
  ascender: "ascender",
  "cap-height": "capHeight",
  "x-height": "xHeight",
};

const rule = <T extends string>(
  style: CSSStyleDeclaration,
  name: string,
  allowed: readonly T[],
  fallback: T,
): T => {
  const value = style.getPropertyValue(name).trim() as T;
  return allowed.includes(value) ? value : fallback;
};

// Between the font lines `--skullet-text-top` and `--skullet-text-bottom` name, the baseline half-leading in
function barOf(rect: Rect, style: CSSStyleDeclaration, fontSize: number) {
  const metrics = metricsOf(style);
  if (!metrics) {
    // No canvas to read the type with: a bar centred in the line
    const height = Math.min(fontSize * 0.72, rect.bottom - rect.top);
    const middle = (rect.top + rect.bottom) / 2;
    return { barTop: middle - height / 2, barBottom: middle + height / 2 };
  }

  const top = rule(
    style,
    "--skullet-text-top",
    Object.keys(TOPS) as TextTop[],
    DEFAULT_TEXT.top,
  );
  const bottom = rule(
    style,
    "--skullet-text-bottom",
    ["baseline", "descender"] as const,
    DEFAULT_TEXT.bottom,
  );

  const box = metrics.ascent + metrics.descent;
  const baseline =
    rect.top + (rect.bottom - rect.top - box) / 2 + metrics.ascent;
  return {
    barTop: baseline - metrics[TOPS[top]],
    barBottom: baseline + (bottom === "descender" ? metrics.descender : 0),
  };
}

const MEDIA = new Set(MEDIA_TAGS);
const TEXT = new Set(TEXT_TAGS);

const LINE_GAP = 0.4; // of the font size — wider than a space, so one line of text stays one bar

// matches a zero alpha in both `rgba(0, 0, 0, 0)` and `color(srgb 0 0 0 / 0)`, never the last channel of `rgb(0, 0, 0)`
const TRANSPARENT = /(?:rgba\([^)]*,|\/)\s*0\)/;

// Unset reads as "" outside a browser engine, which is no paint either
const isSet = (value: string, none: string) => value !== "" && value !== none;

// All the way round: a rule along one side divides, it doesn't make a box a chip
const SIDES = ["Top", "Right", "Bottom", "Left"] as const;
const bordered = (style: CSSStyleDeclaration) =>
  SIDES.every(
    (side) =>
      isSet(style[`border${side}Style`], "none") &&
      isSet(style[`border${side}Width`], "0px"),
  );

// An inset hairline along one side, drawn as a shadow, is a divider like a one-sided border
const isRule = (shadow: string) => {
  const [x = 0, y = 0, blur = 0, spread = 0] = (
    shadow.replace(/rgba?\([^)]*\)|#\w+/g, "").match(/-?[\d.]+px/g) ?? []
  ).map(parseFloat);
  return (
    shadow.includes("inset") &&
    !blur &&
    !spread &&
    (x === 0) !== (y === 0) &&
    Math.abs(x + y) <= 2
  );
};

// A layer in a transparent colour paints nothing, like the `0 0 #0000` ones Tailwind's shadow and ring utilities leave
const shadowPaints = (boxShadow: string) =>
  isSet(boxShadow, "none") &&
  !boxShadow
    .split(/,(?![^(]*\))/)
    .every((shadow) => isRule(shadow) || TRANSPARENT.test(shadow));

const isPainted = (style: CSSStyleDeclaration) =>
  (isSet(style.backgroundColor, "transparent") &&
    !TRANSPARENT.test(style.backgroundColor)) ||
  isSet(style.backgroundImage, "none") ||
  shadowPaints(style.boxShadow) ||
  bordered(style);

const isMedia = (element: Element) => MEDIA.has(native(element).localName);

const isEmptyText = (element: Element) =>
  TEXT.has(native(element).localName) &&
  !element.firstElementChild &&
  !element.textContent?.trim();

/** Labels inside: one per piece of text, however many lines it wraps to or nodes it's split into. */
const countLabels = (element: Element) => {
  const walker = document.createTreeWalker(
    element,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
  );
  const range = document.createRange();
  const pieces: DOMRect[][] = [];
  let nodes = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (native(node).nodeType === Node.TEXT_NODE) {
      const parent = node.parentElement;
      if (!node.textContent?.trim() || !parent) continue;
      nodes++;
      // Visually hidden text, read to screen readers only
      const box = native(parent).getBoundingClientRect();
      if (box.width <= 1 || box.height <= 1) continue;
      range.selectNodeContents(node);
      pieces.push(lineRects(range).filter((r) => r.width || r.height));
    } else if (isEmptyText(node as Element)) {
      nodes++;
      const rects = [...(node as Element).getClientRects()];
      // Nothing to see: an ignored spacer, or a probe a text morph measures with
      if (rects.some((r) => r.width && r.height)) pieces.push(rects);
    }
  }
  // No layout to go by
  if (!pieces.some((rects) => rects.length)) return nodes;

  const reach =
    (parseFloat(getComputedStyle(element).fontSize) || 16) * LINE_GAP;
  // Read once each: a DOMRect's sides are getters, and every one is compared with its neighbours
  const rects = pieces
    .flatMap((piece, i) =>
      piece.map(({ left, right, top, bottom, height }) => ({
        left,
        right,
        top,
        bottom,
        height,
        i,
      })),
    )
    .sort((a, b) => a.top - b.top);

  // Pieces joined into labels: each starts as its own, and merges with any beside it
  const label = pieces.map((_, i) => i);
  const find = (i: number): number =>
    label[i] === i ? i : (label[i] = find(label[i]!));
  let labels = pieces.length;
  rects.forEach((a, at) => {
    // From the top down, so what's beside this starts before it ends
    for (let next = at + 1; next < rects.length; next++) {
      const b = rects[next]!;
      if (b.top > a.bottom) break;
      if (
        Math.min(a.bottom, b.bottom) - b.top >=
          Math.min(a.height, b.height) / 2 &&
        Math.max(a.left, b.left) - Math.min(a.right, b.right) <= reach &&
        find(a.i) !== find(b.i)
      ) {
        label[find(b.i)] = find(a.i);
        labels--;
      }
    }
  });
  return labels;
};

// A painted box around one label (a button, a chip) fills as a block, a card keeps its surface
const isBlock = (element: Element, style: CSSStyleDeclaration) =>
  native(element).hasAttribute(ATTR_BLOCK) ||
  isMedia(element) ||
  (isPainted(style) && countLabels(element) <= 1);

/** Whether any of `records` can change what's drawn of `root`: nothing inside a block or an ignored element is. */
export const changesSkeleton = (root: Element, records: MutationRecord[]) =>
  records.some(({ target, type }) => {
    // A hint's own attributes count: they resize it, or are the hint coming or going
    const { nodeType, parentElement } = native(target);
    const within =
      type === "attributes" || nodeType !== Node.ELEMENT_NODE
        ? parentElement
        : (target as Element);
    const hint =
      within && native(within).closest(`[${ATTR_IGNORE}], [${ATTR_BLOCK}]`);
    // One further out is another skeleton's
    return !hint || !root.contains(hint);
  });

// Media clipped by a rounded parent of the same size, like an avatar, takes the parent's corners
function radiusOf(element: Element, style: CSSStyleDeclaration) {
  const own = native(element);
  const parent = own.parentElement;
  if (parseFloat(style.borderRadius) || !parent) {
    return style.borderRadius || "0px";
  }
  const parentStyle = getComputedStyle(parent);
  const a = own.getBoundingClientRect();
  const b = native(parent).getBoundingClientRect();
  const same =
    Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1;
  return same && parentStyle.overflow !== "visible"
    ? parentStyle.borderRadius
    : style.borderRadius || "0px";
}

// An svg's content box, unturned, about the middle of the box it takes up; one with a surface of its own is that box
function shapeOf(
  element: Element,
  style: CSSStyleDeclaration,
): Pick<Shape, "svg" | "width" | "height"> | null {
  if (native(element).localName !== "svg" || isPainted(style)) return null;
  if (element.hasAttribute(ATTR_BLOCK)) return null;
  const inset = style.boxSizing === "border-box" ? 1 : 0;
  const width =
    px(style.width) - inset * (px(style.paddingLeft) + px(style.paddingRight));
  const height =
    px(style.height) - inset * (px(style.paddingTop) + px(style.paddingBottom));
  return width > 0 && height > 0
    ? { svg: element as SVGSVGElement, width, height }
    : null;
}

const WHOLE = /^(h[1-6]|label)$/; // Never broken, however many lines
const BREAK = 0.45; // of the font size, so about a space
const BREAKABLE = 10; // Font sizes wide, or it's a short line

// Opens a small gap in every other line of a paragraph of three or more, at a place that only hangs on which line it is
function breakLines(lines: Line[]): Line[] {
  const blocks = new Map<number, Line[]>();
  for (const line of lines) {
    if (!line.block) continue;
    const block = blocks.get(line.block);
    if (block) block.push(line);
    else blocks.set(line.block, [line]);
  }

  const broken = new Map<Line, number>();
  for (const [number, block] of blocks) {
    if (block.length < 3) continue;
    block.sort((a, b) => a.top - b.top);
    // Pieces side by side aren't a paragraph, or have their gaps already
    if (
      block.some(
        (b, i) => i && b.top < (block[i - 1]!.top + block[i - 1]!.bottom) / 2,
      )
    )
      continue;
    for (let i = 0; i < block.length - 1; i += 2) {
      const line = block[i]!;
      const width = line.right - line.left;
      if (width < line.fontSize * BREAKABLE) continue;
      // Steps of the golden ratio, so neighbouring lines and paragraphs never break alike
      const place = (number * 0.618 + i * 0.382) % 1;
      broken.set(line, line.left + width * (0.25 + place / 2));
    }
  }
  return lines.flatMap((line) => {
    const at = broken.get(line);
    const half = (line.fontSize * BREAK) / 2;
    return at
      ? [
          { ...line, right: at - half },
          { ...line, left: at + half },
        ]
      : line;
  });
}

const BAND = 64;
const bandsOf = (top: number, bottom: number) => {
  const first = Math.floor(top / BAND);
  return Array.from(
    { length: Math.floor(bottom / BAND) - first + 1 },
    (_, i) => first + i,
  );
};

function toBars(lines: Line[]): SkeletonRect[] {
  // Left to right, so each fragment only ever extends a bar to its left
  lines.sort((a, b) => a.left - b.left);

  const merged: Line[] = [];
  // By where on the page they are, as only lines beside each other can join
  const bands = new Map<number, Set<number>>();
  const place = ({ top, bottom }: Line, index: number) => {
    for (const band of bandsOf(top, bottom)) {
      const here = bands.get(band);
      if (here) here.add(index);
      else bands.set(band, new Set([index]));
    }
  };

  for (const line of lines) {
    let at = Infinity;
    for (const band of bandsOf(line.top, line.bottom)) {
      for (const index of bands.get(band) ?? []) {
        const m = merged[index]!;
        const overlap =
          Math.min(m.bottom, line.bottom) - Math.max(m.top, line.top);
        const shorter = Math.min(m.bottom - m.top, line.bottom - line.top);
        const gap = line.left - m.right;
        if (
          index < at &&
          overlap >= shorter / 2 &&
          gap <= Math.max(m.fontSize, line.fontSize) * LINE_GAP
        ) {
          at = index;
        }
      }
    }

    const last = merged[at];
    if (last) {
      last.left = Math.min(last.left, line.left);
      last.right = Math.max(last.right, line.right);
      last.top = Math.min(last.top, line.top);
      last.bottom = Math.max(last.bottom, line.bottom);
      last.fontSize = Math.max(last.fontSize, line.fontSize);
      last.barTop = Math.min(last.barTop, line.barTop);
      last.barBottom = Math.max(last.barBottom, line.barBottom);
      place(last, at);
    } else {
      place(line, merged.length);
      merged.push({ ...line });
    }
  }

  return breakLines(merged).map((line) => {
    const height = line.barBottom - line.barTop;
    return {
      x: line.left,
      y: line.barTop,
      width: line.right - line.left,
      height,
      radius: line.radius || `${Math.round(height / 3)}px`,
    };
  });
}

/** Marks what's drawn as one block in `root`, its own paint to hide. */
export function markCovered(root: Element, covered: Set<Element>) {
  // Only touched when they change, so a MutationObserver watching `root` settles
  for (const element of root.querySelectorAll(`[${ATTR_COVERED}]`)) {
    if (!covered.has(element)) native(element).removeAttribute(ATTR_COVERED);
  }
  for (const element of covered) {
    const own = native(element);
    if (!own.hasAttribute(ATTR_COVERED)) own.setAttribute(ATTR_COVERED, "");
  }
}

/** Measures what `root` holds into rects relative to `layer`; without `mark`, `root` is left untouched. */
export function measureSkeleton(
  root: HTMLElement,
  layer: HTMLElement,
  {
    mark = true,
    onCovered,
  }: {
    mark?: boolean;
    /** What's drawn as one block, its own paint to hide — for a caller that marks it later, or can't. */
    onCovered?: (covered: Set<Element>) => void;
  } = {},
): SkeletonRect[] {
  for (const font of unsettled) metricsByFont.delete(font);
  unsettled.clear();

  const origin = layer.getBoundingClientRect();
  // Rects are post-transform; bones are drawn inside the same transform
  const scaleX = layer.offsetWidth ? origin.width / layer.offsetWidth : 1;
  const scaleY = layer.offsetHeight ? origin.height / layer.offsetHeight : 1;

  const local = (rect: Rect) => ({
    left: (rect.left - origin.left) / scaleX,
    right: (rect.right - origin.left) / scaleX,
    top: (rect.top - origin.top) / scaleY,
    bottom: (rect.bottom - origin.top) / scaleY,
  });

  const blocks: SkeletonRect[] = [];
  const lines: Line[] = [];
  const covered = new Set<Element>();
  let count = 1;
  const range = document.createRange();

  const addLine = (
    rect: DOMRect,
    style: CSSStyleDeclaration,
    clip: Clip,
    block: number,
  ) => {
    const box = clipped(rect, clip);
    if (!box) return;
    const fontSize = parseFloat(style.fontSize) || 16;
    const line = local(box);
    lines.push({
      ...line,
      fontSize,
      ...barOf(line, style, fontSize),
      radius: style.getPropertyValue("--skullet-radius").trim(),
      block,
    });
  };

  const addText = (node: Text, clip: Clip, block: number) => {
    const start = node.data.search(/\S/);
    if (start < 0 || !node.parentElement) return;
    range.setStart(node, start);
    range.setEnd(node, node.data.trimEnd().length);
    const style = getComputedStyle(node.parentElement);
    for (const rect of lineRects(range)) addLine(rect, style, clip, block);
  };

  const visit = (parent: Element, clip: Clip, block: number) => {
    for (const node of native(parent).childNodes) {
      const { nodeType } = native(node);
      if (nodeType === Node.TEXT_NODE) {
        addText(node as Text, clip, block);
        continue;
      }
      if (nodeType !== Node.ELEMENT_NODE) continue;

      const element = node as Element;
      const own = native(element);
      if (own.hasAttribute(ATTR_IGNORE) || own.hasAttribute(ATTR_OWN)) continue;

      const style = getComputedStyle(element);
      if (style.display === "none") continue;

      if (isBlock(element, style)) {
        const whole = own.getBoundingClientRect();
        const visible = clipped(whole, clip);
        if (visible) {
          const box = local(visible);
          const full = local(whole);
          const shape = shapeOf(element, style);
          blocks.push({
            x: box.left,
            y: box.top,
            width: box.right - box.left,
            height: box.bottom - box.top,
            radius: roundedBy(clip, visible, radiusOf(element, style), style),
            ...(shape && {
              shape: {
                ...shape,
                x: (full.left + full.right - shape.width) / 2 - box.left,
                y: (full.top + full.bottom - shape.height) / 2 - box.top,
              },
            }),
          });
        }
        if (!isMedia(element)) covered.add(element);
        continue;
      }

      const inside =
        !block || WHOLE.test(own.localName)
          ? 0
          : /^(inline|contents)/.test(style.display)
            ? block
            : ++count;

      if (isEmptyText(element)) {
        for (const rect of fillerLines(element, style)) {
          addLine(rect, style, clip, inside);
        }
        continue;
      }

      const clips =
        style.overflowX !== "visible" || style.overflowY !== "visible";
      visit(
        element,
        clips ? clipWithin(clip, own.getBoundingClientRect(), style) : clip,
        inside,
      );
    }
  };

  visit(root, null, count);
  onCovered?.(covered);

  if (mark) markCovered(root, covered);

  return [...blocks, ...toBars(lines)];
}
