import { declarationsIn, FLAGS, NUMBERS, PLAIN } from "./allowed";
import { ATTR_BLOCK, ATTR_IGNORE, ATTR_OWN } from "./constants";
import { native } from "./native";
import { GEOMETRY, SVG } from "./silhouette";
import { cloneSized, isButton, packStyles, sanitize } from "./snapshot";
import { matching } from "./stored";
import { type Vocabulary, vocabularyOf } from "./vocabulary";

// Kept as they are, as none is read out or drawn; storage is stricter
const KEPT = new Set(
  `class id type dir lang role checked selected disabled required rows cols wrap start reversed aria-hidden ${ATTR_OWN} ${ATTR_IGNORE} ${ATTR_BLOCK}`.split(
    " ",
  ),
);
// What a silhouette is drawn from
const DRAWN = new Set(
  `${GEOMETRY} display fill fill-opacity fill-rule opacity stroke stroke-linecap stroke-linejoin stroke-opacity stroke-width vector-effect`.split(
    " ",
  ),
);
const FILE = /url\("[^"\\]*(?:\\[^][^"\\]*)*"\)/g;

const CYCLE = "chstu"; // Within about 2% of the width of English in the usual fonts, and spells nothing
const LETTERS = CYCLE.repeat(40); // By place, so they say nothing of what they cover

// One letter for each script, so its font, direction and line breaks stay as they were
const SCRIPTS = {
  "\\p{RI}{1,2}|\\p{ExtPict}(?:\\ufe0f|\\p{EMod}|\\u200d\\p{ExtPict})*":
    "\u2b1c",
  "\\p{M}": "",
  "\\p{N}": "0",
  "\\p{sc=Han}": "\u56fd",
  "\\p{sc=Hiragana}": "\u306e",
  "[\\p{sc=Katakana}\\u30fc]": "\u30a2",
  "\\p{sc=Hangul}": "\ud55c",
  "\\p{sc=Cyrillic}": "\u043d",
  "\\p{sc=Greek}": "\u03bd",
  "\\p{sc=Arabic}": "\u0628",
  "\\p{sc=Hebrew}": "\u05db",
  "\\p{sc=Devanagari}": "\u0915",
  "[\\p{sc=Thai}\\p{sc=Lao}\\p{sc=Khmer}\\p{sc=Myanmar}]": "\u0e01", // Written with no spaces, but broken between words
  "\\p{sc=Braille}": "\u283f",
  "[\\u249c-\\u24e9\\u{1f110}-\\u{1f189}]": "\u24e7", // Circled and squared letters, which count as symbols
  "\\p{Lu}": "X",
  "\\p{L}": "x",
};
const STANDINS = Object.values(SCRIPTS);
const FOREIGN = new RegExp(`(${Object.keys(SCRIPTS).join(")|(")})`, "gu");

/** `text` as long and broken where it was, with no letter, number or emoji of its own left. */
export function mask(text: string): string {
  const plain = text
    .replace(/[A-Z]/g, "X")
    .replace(/\d/g, "0")
    .replace(/[a-z]+/g, (word, at: number) =>
      LETTERS.slice(at % 5, (at % 5) + word.length).padEnd(word.length, CYCLE),
    );
  if (!/[^\0-\x7f]/.test(plain)) return plain;
  return plain.replace(FOREIGN, (found, ...groups) =>
    /[\0-\x7f]/.test(found) ? found : STANDINS[groups.indexOf(found)]!,
  );
}

/** The inline styles, less the files, strings and comments that could be content. */
function styleOf({ cssText }: CSSStyleDeclaration, words: Vocabulary) {
  if (!/["']|--|\/\*/.test(cssText)) return cssText;
  return declarationsIn(cssText)
    .filter((part) => {
      const colon = part.indexOf(":");
      const name = part.slice(0, colon).trim();
      if (!name.startsWith("--")) return !part.includes("/*");
      const value = part.slice(colon + 1).trim();
      return (
        PLAIN.test(value) ||
        (words.hasProperty(name) && !/["']|\/\*|url\(/i.test(value))
      );
    })
    .join(";")
    .replace(FILE, "linear-gradient(#0000, #0000)"); // Still painted, so still a bone
}

const squash = (css: string) => css.replace(/[\s;]+/g, "");

function tidy(node: HTMLElement, words: Vocabulary) {
  const copy = native(node);
  if (!copy.hasAttributes()) return;
  const drawn = copy.namespaceURI === SVG;
  for (const { name, value } of [...copy.attributes]) {
    if (
      KEPT.has(name) ||
      NUMBERS.test(name) ||
      (drawn && DRAWN.has(name)) ||
      (name === "nonce" && copy.localName === "style") || // Or a policy blocks it when it's drawn
      (name === "value" && isButton(node)) // Only the letter `sanitize` left
    ) {
      continue;
    }
    const tests = words.testsFor(name);
    if (name === "style" && copy.style) {
      const css = styleOf(copy.style, words);
      // As written where nothing was taken out, as CSS can select by it
      if (squash(css) !== squash(value)) copy.style.cssText = css;
    } else if (FLAGS.has(name) || tests.length) {
      const hits = tests.filter((test) => copy.matches(test));
      copy.setAttribute(name, matching(node, name, "", tests, hits));
    } else if (words.has(`@${name}`)) copy.setAttribute(name, mask(value));
    else copy.removeAttribute(name);
  }
}

/** The shape of `root` for this visit, safe to draw from: no script, handler or source, and a mask for its text. */
export function serialize(root: HTMLElement): string {
  const clone = cloneSized(root);
  sanitize(clone);
  const words = vocabularyOf(root, true);
  const unseen: ChildNode[] = [];
  let style: Node | null = null;
  const walker = document.createTreeWalker(clone);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const { nodeType, localName } = native(node as HTMLElement);
    if (nodeType === Node.ELEMENT_NODE) {
      tidy(node as HTMLElement, words);
      if (localName === "style") style = node;
    } else if (nodeType !== Node.TEXT_NODE) unseen.push(node as ChildNode);
    else {
      const text = node as Text;
      // Written out as it is, unlike other text, so a closing tag inside would end it; to CSS it's the same
      text.data =
        text.parentNode === style
          ? text.data.replaceAll("</", "<\\/")
          : mask(text.data);
    }
  }
  for (const node of unseen) node.remove();
  packStyles(clone);
  return clone.innerHTML;
}
