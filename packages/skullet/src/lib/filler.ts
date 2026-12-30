import { textContext } from "./canvas";

const WORDS = [5, 3, 7, 4, 2, 6, 8, 3]; // Letters in each generic word, in turn
export const SHORT = 6; // Under this many em it's likelier a label or a name than a phrase, so it's drawn as one word

const LEAST = 0.1; // Em a letter takes, so a width can't ask for endless ones

/** How wide generic letters and the space between words are, in em. */
export type Letters = { letter: number; thin: number; space: number };

const fontOf = (style: CSSStyleDeclaration) =>
  `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;

/** The width in em of `text` set in `style`, as the browser spaces and cases it. */
export function widthOf(text: string, style: CSSStyleDeclaration): number {
  const context = textContext();
  if (!context) return text.length / 2;
  const cased =
    style.textTransform === "uppercase"
      ? text.toUpperCase()
      : style.textTransform === "lowercase"
        ? text.toLowerCase()
        : text;
  context.font = fontOf(style);
  const spacing = parseFloat(style.letterSpacing) || 0;
  return (
    (context.measureText(cased).width + spacing * [...cased].length) /
    (parseFloat(style.fontSize) || 16)
  );
}

/** Measures letters once for each font it meets. Not for keeping: a font can load since. */
export function letterer() {
  const known = new Map<string, Letters>();
  return (style: CSSStyleDeclaration): Letters => {
    const key = `${fontOf(style)} ${style.letterSpacing} ${style.textTransform}`;
    let letters = known.get(key);
    if (!letters) {
      // Letter-spacing can pull them to nothing, or less
      const letter = Math.max(widthOf("x", style), LEAST);
      letters = {
        letter,
        thin: Math.max(widthOf("i", style), LEAST),
        space: Math.max(widthOf("x x", style) - 2 * letter, 0),
      };
      known.set(key, letters);
    }
    return letters;
  };
}

/** Generic words no wider than `em`, or a `whole` one, with `breaks` line breaks among them: the same every time for the same numbers. */
export function filler(
  em: number,
  breaks: number,
  { letter, thin, space }: Letters,
  whole = em <= SHORT && !breaks,
): string {
  const thins = (room: number) =>
    "i".repeat(Math.max(0, Math.floor(room / thin)));
  if (letter > em) return thins(em) || "i";
  const first = Math.floor(em * 2); // So two texts don't start alike
  // Enough words to break between
  const longest = breaks
    ? Math.max(1, Math.floor(em / letter / (breaks + 1)))
    : Infinity;
  const words: string[] = [];
  let left = em;
  do {
    const room = Math.floor(left / letter + 0.01);
    const length = whole
      ? room
      : Math.min(WORDS[(first + words.length) % WORDS.length]!, room, longest);
    words.push("x".repeat(length));
    left -= length * letter + space;
  } while (left >= letter);
  // A letter too many could wrap, so what's left over is made up in thin ones
  words.push(words.pop()! + thins(left + space));

  // Near even, leaning one way and the other, as lines someone broke themselves are
  const after = new Map<number, number>();
  for (let i = 1; i <= breaks; i++) {
    const lean = (WORDS[(first + i) % WORDS.length]! - 4.5) / 12;
    const word = Math.round(((i + lean) / (breaks + 1)) * words.length);
    const at = Math.min(Math.max(word, 1), words.length);
    after.set(at, (after.get(at) ?? 0) + 1);
  }
  return words
    .map((word, i) =>
      i ? ("\n".repeat(after.get(i) ?? 0) || " ") + word : word,
    )
    .concat("\n ".repeat(after.get(words.length) ?? 0))
    .join("");
}
