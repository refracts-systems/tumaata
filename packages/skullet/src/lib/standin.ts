import { ATTR_DUMMY, TEXT_TAGS } from "./constants";
import { dummyName, dummyText } from "./dummy";

/*
 * Content that's fed data has no markup until there's some, so with no `sample` it's given a stand-in:
 * every field is another, it's a list of three, and it reads as MARK in text. What comes back has every
 * trace of it taken out. Anything that can't be told throws, and the wrapper draws the generic lines instead.
 */

// Deprecated, so no text has them, and nothing draws them: left in a store or a title, it can't be read
export const MARK = "\u206B\u206D\u206B\u206D";
// What a field named for an address reads as where elements are really made: as a whole one, it asks for nothing
const ADDRESS = `data:,${MARK}`;
const ADDRESSES =
  /(?:src|ur[il]|href|link|image|img|photo|picture|pic|avatar|thumb|thumbnail|cover|poster|logo|icon|banner|video)s?$/i;
// Cut short or URL-encoded, too
const MARKED =
  /(?:data(?::|%3A)(?:,|%2C))?(?:[\u206B\u206D]{2,}|(?:%E2%81%A[BD]){2,})|^[\u206B\u206D]$/gi;

const READS = 5000;
const DEPTH = 20; // Fields of fields, so following `next` ends
const PIECES = 500;
export const ROWS = 3;

const PREDICATES = new Set(
  "includes some every has startsWith endsWith".split(" "),
);
// Frameworks move these to the page's head, or they act
export const DROPPED = new Set("title meta link base script".split(" "));
const TEXT = new Set(TEXT_TAGS);
const MEDIA = new Set(
  "audio embed iframe image img input object source track video".split(" "),
);

/** Whether this is what a piece of media would load, which could be worked out from made-up data with no mark left to find. */
export const isLoaded = (tag: string, name: string) =>
  MEDIA.has(tag) &&
  (/^(src|srcset|srcdoc|poster|data)$/i.test(name) ||
    (tag === "image" && /href$/i.test(name)));

/** These two have no box of their own with nothing to load; a video does, sized the same way. */
export const boxFor = (tag: string) =>
  tag === "embed" || tag === "object" ? "video" : tag;

const standIns = new WeakSet<object>();
export const isStandIn = (value: unknown) =>
  ((typeof value === "object" && value !== null) ||
    typeof value === "function") &&
  standIns.has(value);

export const giveUp = (): never => {
  throw new Error("Not drawable without data");
};

// What may be called when stand-ins are objects: all a string, number, date or list can do
const METHODS = new Set(
  [String, Number, Date, Array, Object].flatMap((type) =>
    Object.getOwnPropertyNames(type.prototype),
  ),
);

/** `callable` ones are functions, so any field can be called; Vue lists nothing for a function, so its are objects. */
export function makeStandIn({ callable = true, addresses = false } = {}) {
  let left = READS;
  let open = true;
  const title = typeof document === "undefined" ? "" : document.title;

  const make = (depth: number, called = callable, mark = MARK): unknown => {
    if (open && depth > DEPTH) giveUp();
    const fields = new Map<PropertyKey, unknown>();
    const item = () => make(depth + 1, callable, mark);
    const rows = () => Array.from({ length: ROWS }, item);

    const read = (name: PropertyKey): unknown => {
      switch (name) {
        case "length":
          return ROWS;
        case "toString":
        case "toJSON":
          return () => mark;
        case "map":
        case "flatMap":
          return (each: (...args: unknown[]) => unknown) => {
            const all = rows().map((row, i) => each(row, i, self));
            return name === "map" ? all : all.flat();
          };
        case "forEach":
          return (each: (...args: unknown[]) => unknown) =>
            rows().forEach((row, i) => each(row, i, self));
        case "reduce":
          return (
            each: (...args: unknown[]) => unknown,
            first: unknown = item(),
          ) => rows().reduce((all, row, i) => each(all, row, i, self), first);
        case Symbol.toPrimitive:
          return (hint: string) => (hint === "number" ? NaN : mark);
        case Symbol.iterator:
          return () => rows()[Symbol.iterator]();
        // A promise, or React, would take it for one of its own
        case "then":
        case "$$typeof":
          return undefined;
      }
      if (typeof name === "symbol") return undefined;
      // Vue's `h` takes an object given as children for slots, or with no props before it, for those
      if (!callable && name === "default") return () => MARK;
      if (!callable && name === "innerHTML") return MARK;
      const key = String(name);
      if (key.startsWith("__v_")) return undefined; // How Vue knows its own
      if (PREDICATES.has(key)) return () => false;
      const isMethod = METHODS.has(key);
      // `photos[0]` and `photo.trim()` are as much of one as `photo`
      const same = isMethod || /^\d+$/.test(key);
      const reads =
        addresses && ADDRESSES.test(key) ? ADDRESS : same ? mark : MARK;
      return make(depth + 1, callable || isMethod, reads);
    };

    const spend = () => {
      if (open && --left < 0) giveUp();
    };
    const self: object = new Proxy(called ? () => {} : {}, {
      get(_, name) {
        spend();
        if (!fields.has(name)) fields.set(name, read(name));
        return fields.get(name);
      },
      apply() {
        spend();
        return item();
      },
      has() {
        spend();
        return false;
      },
      ownKeys() {
        spend();
        return [];
      },
      set: () => true,
      deleteProperty: () => true,
    });
    standIns.add(self);
    return self;
  };

  return {
    value: make(0),
    /** Puts back the page's title. Nothing is counted from here, as a timer it left behind must not throw. False once a limit was met, even if the throw was caught. */
    close: () => {
      open = false;
      // Only a made-up one, as the page may have set its own
      if (typeof document !== "undefined" && isMarked(document.title)) {
        document.title = title;
      }
      return left >= 0;
    },
  };
}

// What arithmetic and dates make of it, marked like the rest
const marked = (text: string) =>
  text.startsWith("data:") && !text.startsWith(ADDRESS)
    ? text
    : text.replace(
        /(^|\W)NaN|Invalid Date/g,
        (_, before = "") => before + MARK,
      );
export const isMarked = (text: string) => marked(text).search(MARKED) >= 0;

/** Counts what's looked at, giving up on content too big to draw. */
export function makeBudget() {
  let left = PIECES;
  const count = () => {
    if (--left < 0) giveUp();
  };

  /** Whether `value` is made up, in whole or in part; gives up on anything it can't see into. */
  const isMade = (value: unknown): boolean => {
    if (typeof value === "string") return isMarked(value);
    if (typeof value === "number") return Number.isNaN(value);
    if (typeof value === "function" || isStandIn(value)) return true;
    if (!value || typeof value !== "object") return false;
    count();
    if (value instanceof Date) return Number.isNaN(+value);
    if (Array.isArray(value)) return value.some(isMade);
    if (Object.getPrototypeOf(value) !== Object.prototype) return true;
    return Object.values(value).some(isMade);
  };
  return { count, isMade };
}

/** Which item of which list something is in, and how many texts came before it there. */
export type TextPlace = { row: number | null; texts: number };

/** Each text its own length: never the same as the one before it, nor as its neighbour's in the next item. */
export const nextText = (place: TextPlace, inRow = place.row !== null) =>
  [(place.row ?? 0) + 2 * place.texts++, inRow] as const;

/** `source` with a word in place of each mark, whether it had any, and whether it says anything else. */
export function cleanText(source: string, place: TextPlace) {
  const text = marked(source);
  const rest = text.replace(MARKED, "");
  return {
    made: rest !== text,
    says: /[\p{L}\p{N}]/u.test(rest),
    text: text.replace(MARKED, () => dummyText(...nextText(place)).word),
  };
}

export const wordsFor = (place: TextPlace) =>
  dummyText(...nextText(place)).words;

export const cleanClass = (value: string) =>
  value
    .split(/\s+/)
    .filter((part) => !isMarked(part))
    .join(" ");

/** Markup that any framework's can be read into and written from; `raw` goes through as it is. */
export type Markup =
  | string
  | {
      tag: string;
      attrs: Record<string, unknown>;
      kids: Markup[];
      ns?: string | null;
    }
  | { raw: unknown };

type Tagged = Extract<Markup, { tag: string }>;

// A declaration at a time, past any semicolon in quotes or brackets
const DECLARATIONS =
  /(?:[^;"'(]|"[^"]*"|'[^']*'|\((?:[^()"']|"[^"]*"|'[^']*')*\))+/g;

/** Takes every trace of a stand-in out of `nodes`, with made-up text in place of what it said. */
export function cleanMarkup(nodes: Markup[]): Markup[] {
  const { count, isMade } = makeBudget();

  const clean = (kids: Markup[], tag: string, place: TextPlace): Markup[] => {
    let made = false;
    let bare = true; // Nothing else in there says anything
    const items = itemsOf(kids);
    const cleaned = kids.flatMap((kid): Markup[] => {
      count();
      if (typeof kid === "string") {
        const text = cleanText(kid, place);
        if (text.says) bare = false;
        if (text.made) made = true;
        return [text.text];
      }
      bare = false;
      if ("raw" in kid) return [kid];
      if (isMarked(kid.tag)) giveUp();
      if (DROPPED.has(kid.tag)) return [];
      const nth = items.get(kid);
      if (nth === undefined) return [element(kid, place, false)];
      const row = (place.row ?? 0) * ROWS + nth;
      return [element(kid, { row, texts: 0 }, true)];
    });
    if (!made || !bare) return cleaned;
    return TEXT.has(tag) ? [] : [wordsFor(place)];
  };

  const styleOf = (style: unknown) => {
    if (typeof style === "string") {
      if (!isMarked(style)) return style;
      const rules = style.match(DECLARATIONS) ?? [];
      return rules.filter((rule) => !isMarked(rule)).join(";");
    }
    if (!style || typeof style !== "object" || isStandIn(style)) return "";
    return Object.fromEntries(
      Object.entries(style).filter(([, each]) => !isMade(each)),
    );
  };

  const element = (
    { tag, attrs, kids, ns }: Tagged,
    place: TextPlace,
    isItem: boolean,
  ): Tagged => {
    const kept: Tagged["attrs"] = {};
    for (const [name, value] of Object.entries(attrs)) {
      // Nothing acts in a skeleton
      if (/^on|^srcdoc$/i.test(name) || isLoaded(tag, name)) continue;
      if (name === "class" && typeof value === "string") {
        kept[name] = cleanClass(value);
      } else if (name === "style") {
        const style = styleOf(value);
        if (style) kept[name] = style;
      } else if (!isMade(value)) kept[name] = value;
    }
    // Its words would show in place of the picture
    if (tag === "img") kept.alt = "";
    const box = boxFor(tag);
    if (box !== tag) return { tag: box, attrs: kept, kids: [], ns };
    const inside = clean(kids, tag, place);
    if (
      !TEXT.has(tag) ||
      "innerHTML" in kept ||
      inside.some((kid) => typeof kid !== "string" || kid.trim())
    ) {
      return { tag, attrs: kept, kids: inside, ns };
    }
    // Filled by the stylesheet, with the text chosen here; a paragraph that's an item itself is a page's, not a row's
    const at = nextText(place, place.row !== null && !isItem);
    kept[ATTR_DUMMY] = dummyName(...at);
    return { tag, attrs: kept, kids: [], ns };
  };

  return clean(nodes, "div", { row: null, texts: 0 });
}

// As markup alone tells a list's items: as many alike as a stand-in has
function itemsOf(kids: Markup[]) {
  const alike = new Map<string, Tagged[]>();
  for (const kid of kids) {
    if (typeof kid === "string" || "raw" in kid) continue;
    const key = `${kid.tag} ${kid.attrs.class ?? ""}`;
    const group = alike.get(key);
    if (group) group.push(kid);
    else alike.set(key, [kid]);
  }
  const items = new Map<Markup, number>();
  for (const group of alike.values()) {
    if (group.length >= ROWS) group.forEach((kid, i) => items.set(kid, i));
  }
  return items;
}

const VOID = new Set(
  "area base br col embed hr img input link meta source track wbr".split(" "),
);
// What a browser reads as text up to the closing tag, whatever is in it
const RAW = new Set(
  "style script textarea title iframe noscript noembed noframes xmp".split(" "),
);
const COMMENT = /<!--(?!-?>)/y;
const START = /<([a-z][^ \t\n\f\r"'<>/=]*)/iy;
const ATTRIBUTE =
  /[ \t\n\f\r]+([^ \t\n\f\r"'<>/=]+)(?:="([^"]*)")?(?=[ \t\n\f\r/>])/y;
const CLOSE = /[ \t\n\f\r]*(\/?)>/y;
const END = /<\/([a-z][^ \t\n\f\r"'<>/=]*)[ \t\n\f\r]*>/iy;
const TEXTUAL = /[^<]+/y;

const ENTITIES = { "&quot;": '"', "&#39;": "'", "&lt;": "<", "&gt;": ">" };
const decode = (text: string) =>
  Object.entries(ENTITIES)
    .reduce((all, [entity, char]) => all.replaceAll(entity, char), text)
    .replaceAll("&amp;", "&");
const encode = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;");

/**
 * Reads what a framework's server writes, its escapes kept, each character once. It gives up on anything a
 * browser could read differently, as what's harmless in an attribute could be written back as a tag.
 */
function parseMarkup(html: string): Markup[] {
  const { count } = makeBudget();
  const open: { tag: string; kids: Markup[] }[] = [{ tag: "", kids: [] }];
  let at = 0;
  let drawing = 0; // How many `svg` and `math` it's inside
  const next = (pattern: RegExp) => {
    pattern.lastIndex = at;
    const found = pattern.exec(html);
    if (found) at = pattern.lastIndex;
    return found;
  };
  const upTo = (end: RegExp) => {
    end.lastIndex = at;
    const found = end.exec(html) ?? giveUp();
    const inside = html.slice(at, found.index);
    at = found.index;
    return inside;
  };
  const isDrawing = (name: string) => name === "svg" || name === "math";

  while (at < html.length) {
    const { kids } = open.at(-1)!;
    const text = next(TEXTUAL);
    if (text) {
      count();
      kids.push(text[0]);
      continue;
    }
    if (next(COMMENT)) {
      if (upTo(/-->/g).includes("--!>")) giveUp();
      at += 3;
      continue;
    }
    const end = next(END);
    if (end) {
      if (open.length < 2 || open.pop()!.tag !== end[1]) giveUp();
      if (isDrawing(end[1]!)) drawing--;
      continue;
    }

    const from = at;
    const tag = (next(START) ?? giveUp())[1]!;
    const name = tag.toLowerCase();
    count();
    const attrs: Tagged["attrs"] = {};
    const seen = new Set<string>();
    for (let found; (found = next(ATTRIBUTE)); ) {
      const [, attribute, value = ""] = found;
      const key = attribute!.toLowerCase();
      if (seen.has(key)) giveUp(); // A browser keeps the first
      seen.add(key);
      attrs[attribute!] = key === "style" ? decode(value) : value;
    }
    const closed = !!(next(CLOSE) ?? giveUp())[1];

    if (RAW.has(name)) {
      if (closed) giveUp();
      const inside = upTo(new RegExp(`</${name}(?=[ \\t\\n\\f\\r/>])`, "gi"));
      // In a drawing it's markup after all, and a script's comment can hide its end
      const hides = drawing ? "<" : name === "script" ? "<!--" : null;
      if (hides && inside.includes(hides)) giveUp();
      if (!next(END)) giveUp();
      if (DROPPED.has(name)) continue;
      const whole = html.slice(from, at);
      if (/^(style|textarea)$/.test(name) && !isMarked(whole)) {
        kids.push({ raw: whole });
      } else if (name !== "style") {
        kids.push({ tag, attrs: name === "textarea" ? {} : attrs, kids: [] });
      }
      continue;
    }
    const node = { tag, attrs, kids: [] };
    kids.push(node);
    if (VOID.has(name)) continue;
    if (closed) {
      if (!drawing && !isDrawing(name)) giveUp(); // A browser would leave it open
      continue;
    }
    if (isDrawing(name)) drawing++;
    open.push(node);
  }
  if (open.length > 1) giveUp();
  return open[0]!.kids;
}

const writeMarkup = (nodes: Markup[]): string =>
  nodes
    .map((node) => {
      if (typeof node === "string") return node;
      if ("raw" in node) return String(node.raw);
      const attrs = Object.entries(node.attrs).map(
        ([name, value]) =>
          ` ${name}="${name === "style" ? encode(String(value)) : value}"`,
      );
      const start = `<${node.tag}${attrs.join("")}>`;
      if (VOID.has(node.tag)) return start;
      return `${start}${writeMarkup(node.kids)}</${node.tag}>`;
    })
    .join("");

/** `cleanMarkup` for what a framework's server rendered. */
export const cleanHTML = (html: string) =>
  writeMarkup(cleanMarkup(parseMarkup(html)));

const readNodes = (parent: Element): Markup[] =>
  [...parent.childNodes].flatMap((node): Markup[] => {
    if (node.nodeType === Node.TEXT_NODE) return [node.nodeValue!];
    if (node.nodeType !== Node.ELEMENT_NODE) return [];
    const element = node as HTMLElement;
    const attrs: Tagged["attrs"] = Object.fromEntries(
      [...element.attributes].map(({ name, value }) => [name, value]),
    );
    // Only what the page applied, as its policy may have blocked the attribute
    if ("style" in attrs) attrs.style = element.style.cssText;
    const { localName: tag, namespaceURI: ns } = element;
    return [{ tag, attrs, kids: readNodes(element), ns }];
  });

const writeNodes = (nodes: Markup[]): Node[] =>
  nodes.map((node) => {
    if (typeof node === "string") return document.createTextNode(node);
    if ("raw" in node) return node.raw as Node;
    const element = document.createElementNS(
      node.ns ?? null,
      node.tag,
    ) as HTMLElement;
    for (const [name, value] of Object.entries(node.attrs)) {
      if (name === "style") element.style.cssText = String(value);
      else element.setAttribute(name, String(value));
    }
    element.append(...writeNodes(node.kids));
    return element;
  });

const LOADS = ["src", "srcset", "href", "poster", "data"];

/**
 * `cleanMarkup` for what's in `target`, an element out of the page. An image loads out there too, but not
 * before the next microtask, so what each was given is taken off here, in the task that made it.
 */
export function cleanDrawn(target: Element): Node[] {
  const nodes = readNodes(target);
  for (const name of LOADS) {
    for (const element of target.querySelectorAll(`[${name}]`)) {
      element.removeAttribute(name);
    }
  }
  return writeNodes(cleanMarkup(nodes));
}
