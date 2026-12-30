import {
  declarationsIn,
  FLAGS,
  LAYOUT,
  NAMED,
  NUMBERS,
  PLAIN,
} from "./allowed";
import { ATTR_BLOCK } from "./constants";
import { setApart } from "./fields";
import { filler, letterer, SHORT, widthOf } from "./filler";
import { native } from "./native";
import {
  cloneSized,
  isButton,
  MEDIA,
  packStyles,
  pin,
  REMOVED,
  restore,
  sanitize,
  unpackStyles,
  unstyle,
} from "./snapshot";
import { canParse } from "./trusted";
import {
  finish,
  type Late,
  standIn,
  type Steps,
  type Vocabulary,
  vocabularyOf,
} from "./vocabulary";

const SPREAD = 0.1; // How far a stored width strays from the real one, either way
const BUCKET = 0.5; // Stored widths are rounded to this many em, about a character
const REACH = 0.25; // The furthest a width may stray to wrap to as many lines as the real text
const ROUNDS = 16; // Nudges towards that
const CLOSE = 1 / 4; // Of its height a shape may be off by and still be stored, as the reveal eases the rest: good ones miss by up to a fifth
const MAX_LENGTH = 20_000;
const MAX_EM = 3_000; // Of text in a shape, about a thousand words: WebKit takes four times as long over twice as many
const BREAK = 25; // Em a typed break counts for there, as lines cost more than letters
const EXACT = 3; // Up to this many typed breaks are stored as they are; any more are only roughly counted

/** The inline styles that lay an element out, less anything that could name a person, a file or a page. */
function layoutStyle(from: CSSStyleDeclaration, words: Vocabulary): string {
  const { style } = document.createElement("span");
  const known = (value: string) =>
    !NAMED.test(value) &&
    (value.match(/--[\w-]+/g) ?? []).every(words.hasProperty);

  // Whole declarations first: a shorthand holding `var()` has no longhands to read
  style.cssText = declarationsIn(from.cssText)
    .filter((part) => {
      const name = part.slice(0, part.indexOf(":")).trim();
      // Here rather than below, as taking thousands out of a style one by one takes seconds
      if (name.startsWith("--") && !words.hasProperty(name)) return false;
      return !part.includes("var(") || known(part.replace(/^\s*--/, ""));
    })
    .join(";");
  for (const name of [...style]) {
    const value = style.getPropertyValue(name);
    const kept = name.startsWith("--")
      ? PLAIN.test(value) && words.hasProperty(name)
      : LAYOUT.test(name) &&
        known(value) &&
        // Lines and areas of a grid can be named
        !(
          /^grid-.+(start|end)$/.test(name) &&
          /^$|[a-z]/i.test(value.replace(/auto|span/g, "0"))
        );
    if (!kept) style.removeProperty(name);
  }
  return style.cssText;
}

/** A value for `name` that `tests` tell from others as they did the real one, when only `hits` matched it. */
export function matching(
  node: Element,
  name: string,
  kept: string,
  tests: string[],
  hits: string[],
) {
  const copy = native(node);
  copy.setAttribute(name, kept);
  return tests.some((test) => copy.matches(test) !== hits.includes(test))
    ? standIn(hits, kept)
    : kept;
}

/** Leaves `copy` only what the page's CSS selects by and what sizes a box. */
function scrub(original: Element, node: HTMLElement, words: Vocabulary) {
  const copy = native(node);
  const style = copy.style ? layoutStyle(copy.style, words) : "";
  copy.removeAttribute("style");
  for (const { name, value } of [...copy.attributes]) {
    const tests = words.testsFor(name);
    const hits = tests.filter((test) => copy.matches(test));
    let kept: string | undefined;
    if (name === "class") {
      kept = value
        .split(/\s+/)
        .filter((token) => words.has(`.${token}`))
        .join(" ");
    } else if (name === "id" && words.has(`#${value}`)) kept = value;
    else if (
      (NUMBERS.test(name) && /^\d{1,4}%?$/.test(value)) ||
      (name === "aria-hidden" && value === "true") ||
      (name === "value" && isButton(node)) // Only the letter `sanitize` left
    ) {
      kept = value;
    } else if (name === "dir") kept = getComputedStyle(original).direction;
    // As the browser reads it: one of its own kinds, whose margins differ
    else if (name === "type" && copy.localName === "input") {
      kept = (original as HTMLInputElement).type;
    } else if (FLAGS.has(name) && value !== "false") kept = "";

    if (tests.length) {
      kept ??= NUMBERS.test(name) ? "0" : ""; // A drawing logs an error for an empty size
      kept = matching(node, name, kept, tests, hits);
    }
    if (words.has(`@${name}`)) {
      const style = getComputedStyle(original);
      const em = approximate(widthOf(value, style));
      kept = filler(em, 0, letterer()(style));
    }
    if (kept || (kept === "" && name !== "class"))
      copy.setAttribute(name, kept);
    else copy.removeAttribute(name);
  }
  if (style) copy.style.cssText = style;
}

function standInFor(original: Element, copy: HTMLElement) {
  const stand = copy.ownerDocument.createElement("span");
  for (const { name, value } of copy.attributes)
    if (name !== "style") stand.setAttribute(name, value);
  stand.style.cssText = copy.style.cssText;
  const { display } = getComputedStyle(original);
  stand.style.display = display;
  if (original.shadowRoot) {
    pin(original, stand);
    stand.style.display = display.replace(/^inline$/, "inline-block");
    stand.setAttribute(ATTR_BLOCK, "");
    stand.textContent = "\ufeff"; // Takes no room, but sits it on the line as its own text did
  } else {
    stand.append(...copy.childNodes);
  }
  return stand;
}

const bucket = (em: number) => Math.max(1, Math.round(em / BUCKET)) * BUCKET;
const floor = (em: number) => Math.max(1, Math.floor(em / BUCKET)) * BUCKET;
const stray = () => 1 + SPREAD * (2 * Math.random() - 1);
const approximate = (em: number) => bucket(em * stray());

function approximateBreaks(count: number, before: number) {
  if (count <= EXACT) return count;
  const most = Math.max(1, Math.round(count * SPREAD));
  if (before && Math.abs(before - count) <= most) return before;
  return count - most + Math.floor(Math.random() * (2 * most + 1));
}

/** Text on the page, up to the next element, and the rough numbers stored for it. */
type Run = {
  nodes: Text[];
  copy: Text;
  trial?: Text;
  real: number;
  em: number;
  breaks: number;
  whole?: boolean;
  /** How much taller each line may be than a generic word's. */
  taller: number;
};

/** A control or a custom element as wide as its own text, and the rough width stored for it. */
type Box = { copy: HTMLElement; real: number; em: number };

const hugsText = (element: Element) =>
  !!native(element).shadowRoot ||
  native(element).localName === "select" ||
  isButton(element) ||
  getComputedStyle(element).getPropertyValue("field-sizing") === "content";

function loosen(original: Element, copy: HTMLElement): Box | null {
  const own = native(original);
  const { width, height } = own.getBoundingClientRect();
  if (!width) return null;
  const { style } = native(copy);
  for (const name of ["width", "min-width", "max-width", "aspect-ratio"]) {
    style.removeProperty(name);
  }
  style.height = `${height}px`;
  const parent = own.parentElement!;
  const { paddingLeft, paddingRight } = getComputedStyle(parent);
  const room =
    native(parent).clientWidth -
    parseFloat(paddingLeft) -
    parseFloat(paddingRight);
  const fills = Math.abs(width - room) < 1;
  style.width = fills ? "100%" : "0";
  style.maxWidth = "100%";
  const real = width / parseFloat(getComputedStyle(original).fontSize);
  return fills ? null : { copy, real, em: 0 };
}

const textsIn = (root: Node) => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    if (text.data.trim()) texts.push(text);
  }
  return texts;
};

// Glyphs that can come from a font of their own, with lines of its own height
const FOREIGN = /[^\p{sc=Latin}\p{sc=Common}]|\p{Extended_Pictographic}/u;

const keepsBreaks = (style: CSSStyleDeclaration) =>
  /pre|break-spaces/.test(style.whiteSpace);

const WHOLE = /^[^\s\-/?\u2010-\u2015\u00ad\u200b]+$/; // Nowhere a browser would break it

type Size = {
  em: number;
  breaks: number;
  /** One word, which can't wrap and so holds its box open: said only where its length says otherwise. */
  whole?: boolean;
};

const write = ({ em, breaks, whole }: Size) =>
  `${em}${whole === undefined ? "" : whole ? "!" : "~"}${breaks ? `/${breaks}` : ""}`;

const read = (text: string) => {
  const [em, breaks] = text.split("/");
  return {
    em: parseFloat(em!) || 0,
    breaks: parseInt(breaks ?? "") || 0,
    whole: em!.includes("!") || (em!.includes("~") ? false : undefined),
    lead: /^\s/.test(text) ? " " : "",
    trail: /\s$/.test(text) ? " " : "",
  };
};

const sizes = new WeakMap<Text, ReturnType<typeof read>>();
const sizeOf = (text: Text) => sizes.get(text) ?? read(text.data);
const styleOf = (text: Node) => getComputedStyle(text.parentElement!);

/** Puts generic words in place of every width in a stored shape, in the fonts it now has; true if any changed. */
export function fillStored(root: HTMLElement): boolean {
  const texts = textsIn(root);
  const lettersOf = letterer();
  let room = MAX_EM * 1.5; // Storage can hold anything by now
  const filled = texts.map((text) => {
    const size = sizeOf(text);
    sizes.set(text, size);
    const style = styleOf(text);
    const em = Math.min(size.em, room);
    const breaks = Math.min(size.breaks, Math.floor(room / BREAK));
    room = Math.max(0, room - em - breaks * BREAK);
    const words = filler(em, breaks, lettersOf(style), size.whole);
    return {
      text,
      data: size.lead + words + size.trail,
      wrapped: size.breaks > 0 && !keepsBreaks(style),
    };
  });
  let changed = false;
  for (const { text, wrapped, data } of filled) {
    if (text.data !== data) {
      text.data = data;
      changed = true;
    }
    if (wrapped) {
      const lines = document.createElement("span");
      lines.style.whiteSpace = "pre-line";
      text.replaceWith(lines);
      lines.append(text);
    }
  }
  return changed;
}

const blockOf = (text: Text, root: Element) => {
  let element = text.parentElement!;
  while (
    element !== root &&
    /^(inline|contents)$/.test(getComputedStyle(element).display)
  ) {
    element = native(element).parentElement!;
  }
  return element;
};

// By the text itself: a stretched box is as tall as its neighbours
function linesOf(texts: Text[]) {
  const range = document.createRange();
  const rects: DOMRect[] = [];
  for (const text of texts) {
    range.selectNodeContents(text);
    rects.push(...range.getClientRects());
  }
  rects.sort((a, b) => a.top - b.top);
  let count = 0;
  let bottom = -Infinity;
  for (const rect of rects) {
    if (!rect.height || rect.top + rect.height / 2 < bottom) continue;
    count++;
    bottom = rect.bottom;
  }
  const height = rects.length ? bottom - rects[0]!.top : 0;
  return { count, height };
}

// Not a drawing's insides, which can reach out of its box
const heightOf = (root: Element) => {
  const boxes = Array.from(root.querySelectorAll("*:not(svg *)"), (element) =>
    native(element).getBoundingClientRect(),
  ).filter(({ height }) => height);
  if (!boxes.length) return 0;
  return (
    Math.max(...boxes.map(({ bottom }) => bottom)) -
    Math.min(...boxes.map(({ top }) => top))
  );
};

/** Nudges each width until its words take the lines the real text does; false if the copy is still far from the content's height. */
function* settle(
  element: HTMLElement,
  trial: HTMLElement,
  runs: Run[],
  unsure: boolean,
  late: Late,
): Steps<boolean> {
  const { width } = getComputedStyle(element);
  trial.style.cssText += `;position:absolute!important;visibility:hidden!important;width:${width}!important;height:auto!important;animation:none!important;transition:none!important`;

  const texts = textsIn(trial);
  const blocks = new Map<Element, Run[]>();
  runs.forEach((run, i) => {
    run.trial = texts[i]!;
    const block = blockOf(run.nodes[0]!, element);
    blocks.set(block, [...(blocks.get(block) ?? []), run]);
  });
  const groups = Array.from(blocks.values(), (of) => ({
    of,
    wraps: !/^(pre|nowrap)$/.test(styleOf(of[0]!.nodes[0]!).whiteSpace),
    want: linesOf(of.flatMap(({ nodes }) => nodes)),
  }));
  const height = heightOf(element);

  const aside = document.createElement("div");
  setApart(trial, aside, "trial");
  const enter = () => {
    element.after(aside); // First, or its radios join the page's groups
    element.after(trial);
  };
  const leave = () => {
    aside.remove();
    trial.remove();
  };

  if (late()) yield;
  try {
    enter();
    for (let round = 0; round < ROUNDS; round++) {
      for (const { trial, em, breaks } of runs) {
        sizes.set(trial!, { ...sizeOf(trial!), em, breaks });
      }
      fillStored(trial);
      let settled = true;
      for (const { want, of, wraps } of groups) {
        const have = linesOf(of.map(({ trial }) => trial!));
        const over = Math.sign(have.count - want.count);
        const single = want.count === 1;
        if (!over || !wraps) continue;
        settled = false;
        for (const run of of) {
          const step = 1 - over * (0.01 + Math.random() * 0.06);
          const moved = bucket(run.em * step);
          const next =
            moved === run.em ? Math.max(BUCKET, run.em - over * BUCKET) : moved;
          const reach = Math.max(run.real * REACH, BUCKET);
          if (single || Math.abs(next - run.real) <= reach) run.em = next;
        }
      }
      if (settled) break;
      if (late()) {
        leave(); // Never in the page for a frame
        yield;
        enter();
      }
      // A line can be pushed over by one beside it, so none on a single line stays wider than it was
      if (round > 2) {
        for (const { want, of } of groups) {
          if (want.count !== 1) continue;
          for (const run of of) run.em = Math.min(run.em, floor(run.real));
        }
      }
    }
    const line = Math.max(
      1,
      ...groups.map(({ want }) => want.height / (want.count || 1)),
    );
    const taller = groups.reduce(
      (sum, { of, want }) =>
        sum + want.count * Math.max(...of.map((run) => run.taller)),
      0,
    );
    const reach = unsure ? line : Math.max(line, height * CLOSE);
    return Math.abs(heightOf(trial) - height) <= reach + taller;
  } finally {
    leave();
  }
}

/**
 * The markup of `element` to keep across visits, or null if it can't be copied well: its structure, the names
 * the page's CSS selects by, its inline layout, and about how wide each text is. `before` is what's stored now.
 */
export function* storing(
  element: HTMLElement,
  before: () => string | undefined,
  late: Late,
): Steps<string | null> {
  // First, as a later copy for this visit goes by the stylesheets read here
  const words = vocabularyOf(element);

  // Too many elements to fit: each is at least `<p></p>`, but for these and what media holds, which isn't kept
  const least = element.querySelectorAll(
    `*:not(br, hr, wbr, ${REMOVED}, :is(${[...MEDIA]}) *)`,
  ).length;
  if (least * 7 > MAX_LENGTH || !canParse()) return null;

  const clone = cloneSized(element);
  const pairs: [original: Node, copy: Node][] = [];
  const original = document.createTreeWalker(element);
  const copy = document.createTreeWalker(clone);
  while (original.nextNode() && copy.nextNode()) {
    pairs.push([original.currentNode, copy.currentNode]);
  }
  const stands = sanitize(clone);
  const scrubbed = new Set<Element>();
  const boxes: Box[] = [];
  for (const [a, copied] of pairs) {
    if (late()) yield;
    const b = stands.get(copied) ?? copied;
    if (!clone.contains(b)) continue;
    const { nodeType, localName } = native(b as Element);
    if (nodeType === Node.TEXT_NODE) continue;
    if (nodeType !== Node.ELEMENT_NODE) {
      (b as ChildNode).remove();
      continue;
    }
    if (MEDIA.has(localName) && localName !== "picture") {
      (b as Element).replaceChildren();
    }
    scrub(a as Element, b as HTMLElement, words);
    let copy = b as HTMLElement;
    // In the page again, one would run
    if (customElements.get(localName)) {
      copy = standInFor(a as Element, copy);
      (b as Element).replaceWith(copy);
    }
    if (localName === "style") copy = unstyle(copy); // Its rules are only widths by now
    scrubbed.add(copy);
    const box = hugsText(a as Element) && loosen(a as Element, copy);
    if (box) boxes.push(box);
  }

  // One that got past the scrub could hold anything
  for (const element of clone.querySelectorAll("*")) {
    if (!scrubbed.has(element)) return null;
  }

  // Too long even with no text in it, so none is worth measuring
  if (
    clone.innerHTML.replace(/<br>/g, "").replace(/>[^<]+/g, ">").length >
    MAX_LENGTH
  ) {
    return null;
  }

  const runs: Run[] = [];
  for (const [a, b] of pairs) {
    if (late()) yield;
    if (native(b).nodeType !== Node.TEXT_NODE || !clone.contains(b)) continue;
    const copy = b as Text;
    const between: Element[] = [];
    let previous = copy.previousSibling;
    while (previous?.nodeName === "BR") {
      between.push(previous as Element);
      previous = previous.previousSibling;
    }
    const last = runs.at(-1);
    const typed = keepsBreaks(styleOf(a))
      ? copy.data.split("\n").length - 1
      : 0;
    if (last && last.copy === previous) {
      // Breaks inside a text are counted, never placed; frameworks also split one text over several nodes
      last.copy.data += (between.length ? " " : "") + copy.data;
      last.breaks += between.length + typed;
      last.nodes.push(a as Text);
      for (const node of between) node.remove();
      copy.remove();
    } else {
      const nodes = [a as Text];
      runs.push({
        nodes,
        copy,
        real: 0,
        em: 0,
        breaks: typed,
        taller: 0,
      });
    }
  }

  const texts = runs.filter(({ copy, breaks }) => {
    if (copy.data.trim()) return true;
    copy.data = "\n".repeat(breaks) || " "; // Between elements a break is markup, like a <br>
    return false;
  });
  const typed = texts.map(({ breaks }) => breaks);
  let size = 0;
  for (const run of texts) {
    if (late()) yield;
    const style = styleOf(run.nodes[0]!);
    const text = run.copy.data.replace(/\s+/g, " ").trim();
    const foreign = FOREIGN.test(text);
    run.real = widthOf(text, style);
    if (run.real > SHORT) {
      run.whole = (!run.breaks && !foreign && WHOLE.test(text)) || undefined;
    } else if (linesOf(run.nodes).count > run.breaks + 1) run.whole = false;
    run.taller =
      style.lineHeight === "normal" && foreign ? parseFloat(style.fontSize) : 0;
    size += run.real + run.breaks * BREAK;
    if (size > MAX_EM) return null;
  }

  const marked = () => {
    unpackStyles(clone);
    for (const { copy, em } of boxes) native(copy).style.width = `${em}em`;
    for (const run of texts) {
      const { data } = run.copy;
      run.copy.data = `${/^\s/.test(data) ? " " : ""}${write(run)}${/\s$/.test(data) ? " " : ""}`;
    }
    packStyles(clone);
    return clone.innerHTML;
  };

  if (late()) yield;
  const last = before() ?? "";
  const lastTexts = (last.match(/(^|>)\s*\d[^<]*/g) ?? []).map((text) =>
    read(text.replace(/^>/, "")),
  );
  const lastBoxes = Array.from(
    last.matchAll(/[^-]width: ([\d.]+)em; max-width: 100%/g),
    ([, em]) => parseFloat(em!),
  );
  // Kept while it's still within reach, so saving again and again can't average the offset away
  const keptOr = (em: number | undefined, real: number) =>
    em && Math.abs(em - real) <= Math.max(real * REACH, BUCKET) + BUCKET / 2
      ? em
      : approximate(real);

  boxes.forEach((box, i) => {
    box.em = keptOr(lastBoxes[i], box.real);
  });
  texts.forEach((run, i) => {
    run.em = keptOr(lastTexts[i]?.em, run.real);
    run.breaks = approximateBreaks(typed[i]!, lastTexts[i]?.breaks ?? 0);
  });
  const html = marked();
  if (html.length > MAX_LENGTH) return null;
  const trial = element.cloneNode(false) as HTMLElement;
  trial.inert = true;
  trial.append(restore(html));
  // Lost with the stylesheet that names them, perhaps
  const unsure =
    words.partial &&
    [...element.querySelectorAll("[class], [id]")].some((node) => {
      const { classList, id } = native(node);
      return (
        (id && !words.has(`#${id}`)) ||
        [...classList].some((name) => !words.has(`.${name}`))
      );
    });
  return (yield* settle(element, trial, texts, unsure, late)) ? marked() : null;
}

/** `storing` in one go. */
export const store = (
  element: HTMLElement,
  before: () => string | undefined = () => undefined,
) => finish(storing(element, before, () => false));
