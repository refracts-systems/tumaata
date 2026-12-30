import { FLAGS, layoutOnly, NUMBERS } from "./allowed";
import { ATTR_APART, ATTR_COVERED, ATTR_STYLE, MEDIA_TAGS } from "./constants";
import { native } from "./native";
import { parseInert } from "./trusted";
import { type Vocabulary, vocabularyOf } from "./vocabulary";

export const MEDIA = new Set(MEDIA_TAGS);
export const REMOVED = `script, noscript, template, base, meta, link, [${ATTR_APART}]`;
const REPLACED = new Set(["iframe", "object", "embed"]);
const STRIPPED = new Set([
  "src",
  "srcset",
  "sizes",
  "poster",
  "data",
  "srcdoc",
  "action",
  "formaction",
  "value",
  "alt",
  ATTR_COVERED,
]);

export const fill = (value: string) =>
  value.replace(/[A-Z]/g, "X").replace(/[a-z]/g, "x").replace(/\d/g, "0");

export const isButton = (element: Element) =>
  element.localName === "input" &&
  /^(button|submit|reset)$/.test((element as HTMLInputElement).type);

/** Takes out of `root` what runs or loads; returns what stands in for each element it replaced. */
export function sanitize(root: ParentNode) {
  const stands = new Map<Node, HTMLElement>();
  for (const element of root.querySelectorAll(REMOVED)) element.remove();

  for (const node of root.querySelectorAll("*")) {
    const element = native(node);
    if (REPLACED.has(element.localName)) {
      const stand = document.createElement("span");
      stand.style.cssText = element.getAttribute("style") ?? "";
      stand.style.display ||= "inline-block";
      element.replaceWith(stand);
      stands.set(node, stand);
      continue;
    }

    for (const attribute of element.hasAttributes()
      ? [...element.attributes]
      : []) {
      const { name, value } = attribute;
      const lower = name.toLowerCase();
      const unsafe =
        lower.startsWith("on") ||
        STRIPPED.has(lower) ||
        (lower.endsWith("href") && /^\s*javascript:/i.test(value));
      // The node, as a name is lowercased first and can miss
      if (unsafe) element.removeAttributeNode(attribute);
    }

    if (element.localName === "img") element.setAttribute("alt", "");
    // With no label it sits on another baseline, and a line of it is another height
    if (isButton(node)) element.setAttribute("value", "x");
  }

  for (const source of root.querySelectorAll("video source, picture source")) {
    source.remove();
  }
  return stands;
}

/** Swaps a `<style>` for an element as unseen that no policy has a say in. */
export function unstyle(style: Element) {
  const stand = style.ownerDocument.createElement("datalist");
  stand.append(...style.childNodes);
  style.replaceWith(stand);
  return stand;
}

/** A clone of `root`, in `document`, with no style in it that the page's policy had blocked: WebKit applies those to a clone. */
export function copyOf<T extends HTMLElement>(root: T, into = document): T {
  // Asked before cloning, after which a browser lists a blocked style as if it were applied
  const blocked = Array.from(
    root.querySelectorAll<HTMLElement>("[style]"),
    (node) => {
      const element = native(node);
      // `style` only where it's empty: reading it keeps it so, but WebKit then takes over a second to clone a long one
      return !element.attributeStyleMap?.size && element.style?.length === 0;
    },
  );
  const copy = into.importNode(root, true);
  copy.querySelectorAll("[style]").forEach((element, i) => {
    if (blocked[i]) native(element).removeAttribute("style");
  });
  const sheets = copy.querySelectorAll("style");
  root.querySelectorAll("style").forEach(({ sheet, nonce }, i) => {
    if (!sheet)
      unstyle(sheets[i]!); // Blocked once already
    else if (nonce) sheets[i]!.setAttribute("nonce", nonce);
  });
  return copy;
}

/** Moves inline styles to an attribute no policy blocks. One not spelled as the browser would was parsed from HTML, so the page allows those. */
export function packStyles(root: ParentNode) {
  for (const node of root.querySelectorAll<HTMLElement>("[style]")) {
    const element = native(node);
    const css = element.getAttribute("style")!;
    if (css !== element.style?.cssText) continue;
    element.removeAttribute("style");
    element.setAttribute(ATTR_STYLE, css);
  }
}

export function unpackStyles(root: ParentNode) {
  for (const node of root.querySelectorAll<HTMLElement>(`[${ATTR_STYLE}]`)) {
    const element = native(node);
    // None on an element of some other namespace
    if (element.style)
      element.style.cssText = element.getAttribute(ATTR_STYLE)!;
    element.removeAttribute(ATTR_STYLE);
  }
}

// Chromium never frees an <img> cloned into the live document and then stripped of its src
let inert: Document | undefined;

/** A copy of `root` with its media at their sizes. */
export function cloneSized(root: HTMLElement) {
  inert ??= document.implementation.createHTMLDocument("");
  const clone = copyOf(root, inert);
  // The page's own markup can't use it to get a blocked style applied
  for (const planted of clone.querySelectorAll(`[${ATTR_STYLE}]`)) {
    native(planted).removeAttribute(ATTR_STYLE);
  }
  const media = `${[...MEDIA, ...REPLACED]}`;
  const copies = clone.querySelectorAll<HTMLElement>(media);
  root.querySelectorAll(media).forEach((node, i) => pin(node, copies[i]!));
  return clone;
}

/** Holds `b` to the size of `a`. */
export function pin(a: Element, b: HTMLElement) {
  const rect = a.getBoundingClientRect();
  b.style.boxSizing = "border-box";
  b.style.width = `${rect.width}px`;
  if (rect.width && rect.height) {
    // Its proportions, not its pixels: restored somewhere narrower, it scales down as the real one would
    b.style.maxWidth = "100%";
    const { minWidth, alignSelf } = getComputedStyle(a);
    const parent = native(a).parentElement;
    if (minWidth === "auto" && parent) {
      // With nothing loaded in it, Safari lets text beside it squeeze it
      b.style.minWidth = `min(${rect.width}px, 100%)`;
      const align =
        alignSelf === "auto" ? getComputedStyle(parent).alignItems : alignSelf;
      // Its own height kept it from stretching to its row's
      if (/^(normal|stretch)$/.test(align)) b.style.alignSelf = "flex-start";
    }
    b.style.height = "auto";
    b.style.aspectRatio = `${rect.width} / ${rect.height}`;
  } else {
    b.style.height = `${rect.height}px`;
  }
}

const HTML = "http://www.w3.org/1999/xhtml";

/** `node`, or in place of one the page has a class for, or may yet, an element that never becomes one. */
function plain(node: Element) {
  const { localName, namespaceURI, attributes, childNodes } = native(node);
  const isCustom = namespaceURI === HTML && localName.includes("-");
  if (!isCustom && !native(node).hasAttribute("is")) return;
  let stand = document.createElement(isCustom ? "span" : localName);
  if (isCustom && /^[\w-]+$/.test(localName)) {
    // CSS goes by a tag in any namespace, but only HTML's takes styles of its own: one with those stays, to keep its size
    if (!native(node).hasAttribute(ATTR_STYLE)) {
      stand = document.createElementNS(null, localName) as HTMLElement;
    } else if (!customElements.get(localName)) return;
  }
  for (const { name, value } of attributes) {
    if (name !== "is") stand.setAttribute(name, value);
  }
  stand.append(...childNodes);
  native(node).replaceWith(stand);
}

/** Whether a stored shape can hold this: by itself, or only as a name the page's CSS selects by, as stylesheets are slow to read. */
function isAllowed(
  element: Element,
  { name, value }: Attr,
  words: () => Vocabulary,
) {
  if (
    /^(class|dir|type|is)$/.test(name) || // `plain` goes by `is`, and leaves it out
    name === ATTR_STYLE ||
    FLAGS.has(name) ||
    (NUMBERS.test(name) && /^\d{0,4}%?$/.test(value)) ||
    (name === "aria-hidden" && value === "true") ||
    (name === "alt" && !value) ||
    (name === "value" && isButton(element))
  ) {
    return true;
  }
  if (name === "style") return false; // Only ever packed
  if (name === "id") return words().has(`#${value}`);
  return !!words().testsFor(name).length || words().has(`@${name}`);
}

/** Markup to draw from. `stored` is from an earlier visit, so anything could have written it: nothing in it may load, or act. */
export function restore(
  html: string,
  stored = false,
  page: Element = document.documentElement,
): DocumentFragment {
  const content = parseInert(html);
  sanitize(content);
  if (!stored) {
    unpackStyles(content);
    return content;
  }
  for (const drawn of content.querySelectorAll("svg, style")) {
    drawn.replaceChildren();
  }
  let read: Vocabulary | undefined;
  const words = () =>
    (read ??= vocabularyOf(page.isConnected ? page : document.documentElement));
  for (const node of content.querySelectorAll("*")) {
    const element = native(node);
    for (const attribute of [...element.attributes]) {
      const { name, value } = attribute;
      if (
        /(url|src|image|image-set)\(/i.test(value) ||
        value.includes("\\") || // CSS unescapes it, into a `url()` too
        (value && /^(background|(.*:)?href)$/i.test(name)) ||
        !isAllowed(node, attribute, words)
      ) {
        element.removeAttributeNode(attribute);
      } else if (name === ATTR_STYLE) attribute.value = layoutOnly(value);
    }
    plain(node);
  }
  unpackStyles(content);
  return content;
}

const signature = (element: Element, depth: number): string =>
  [...native(element).children]
    .map((node) => {
      const child = native(node);
      const classes = [...child.classList].sort().join(".");
      const inner =
        depth > 1 && child.firstElementChild
          ? `(${signature(node, depth - 1)})`
          : "";
      return `${child.localName}${classes ? `.${classes}` : ""}${inner}`;
    })
    .join(",");

export const hash = (value: string) => {
  let h = 5381;
  for (let i = 0; i < value.length; i++) h = (h * 33) ^ value.charCodeAt(i);
  return (h >>> 0).toString(36);
};

/** Identifies content by its page and the shape of its top two levels — the parts that rarely hang on data. */
export function autoKey(element: Element): string | null {
  const shape = signature(element, 2);
  return shape ? `${location.pathname}|${hash(shape)}` : null;
}
