import { ATTR_BLOCK, ATTR_IGNORE, ATTR_OWN } from "./constants";

/* All that a stored shape may hold, checked as it's written and again as it's read: anything could have written it since. */

// Attributes that size a box by themselves; media and fields are pinned to theirs as well
export const NUMBERS =
  /^(width|height|colspan|rowspan|span|border|cellpadding|cellspacing|size)$/;
export const FLAGS = new Set([
  "hidden",
  "open",
  "multiple",
  "nowrap",
  "href",
  "popover",
  ATTR_OWN,
  ATTR_IGNORE,
  ATTR_BLOCK,
]);

// Only properties whose values are numbers, colours and keywords: none takes a name of the author's
export const LAYOUT =
  /^(display|position|float|clear|box-sizing|((min|max)-)?(width|height|inline-size|block-size)|(margin|padding|inset|border|overflow|outline|flex|grid|align|justify|place|word|white-space|column|-webkit-(line-clamp|box|border))(-.+)?|columns|top|right|bottom|left|order|gap|row-gap|aspect-ratio|font-(size|weight|style|stretch)|line-height|letter-spacing|text-(align|indent|transform|overflow|wrap(-.+)?)|vertical-align|transform|transform-origin|translate|scale|rotate|zoom|opacity|visibility|background(-(color|clip|size))?|box-shadow|z-index|direction|writing-mode|table-layout|object-fit|hyphens|tab-size|line-clamp|contain|container-type|contain-intrinsic-.+)$/;
export const NAMED =
  /["'\\[]|\/\*|(url|image(-set)?|src|element|attr|env|paint)\(|var\([^,)]*, *[a-z]/i;
export const PLAIN =
  /^(-?[\d.]+(px|r?em|%|fr|ch|ex|lh|s?v[whib]|[dl]v[whib]|deg|turn|m?s)?|#[\da-f]{3,8}|(rgb|hsl|ok?lch|ok?lab|lch|lab|hwb)a?\([-\d\s.,%/deg]+\))$/i;

// What a semicolon can sit in, each matched whole or to the end, so no part is read twice
const OPAQUE =
  /\\[^]|"[^"\\]*(?:\\[^][^"\\]*)*(?:"|$)|'[^'\\]*(?:\\[^][^'\\]*)*(?:'|$)|\/\*[^*]*(?:\*(?!\/)[^*]*)*(?:\*\/|$)|[()[\]{};]/g;

export function declarationsIn(css: string) {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  for (const { 0: token, index } of css.matchAll(OPAQUE)) {
    if ("([{".includes(token)) depth++;
    else if (")]}".includes(token)) depth--;
    else if (token === ";" && depth <= 0) {
      parts.push(css.slice(start, index));
      start = index + 1;
    }
  }
  return [...parts, css.slice(start)];
}

/** `css`, less anything a stored shape's own styles never hold. */
export const layoutOnly = (css: string) =>
  declarationsIn(css)
    .filter((part) => {
      const colon = part.indexOf(":");
      const name = part.slice(0, colon).trim();
      const value = part.slice(colon + 1).replace(/!\s*important\s*$/i, "");
      return name.startsWith("--")
        ? PLAIN.test(value.trim())
        : LAYOUT.test(name) && !NAMED.test(value);
    })
    .join(";");
