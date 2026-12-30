/*
 * The text an empty element is drawn with before any has loaded. The same for the same place, so a
 * re-measure or a hydration changes nothing. Zeros only, which measuring knows for made-up text.
 */

const WORDS = [
  4, 6, 5, 3, 7, 2, 4, 5, 6, 4, 5, 3, 5, 7, 4, 2, 6, 4, 5, 4, 3, 6,
];
const zeros = (...lengths: number[]) =>
  lengths.map((length) => "0".repeat(length)).join(" ");
const sentence = (words: number, from: number) =>
  zeros(
    ...Array.from(
      { length: words },
      (_, i) => WORDS[(from + i) % WORDS.length]!,
    ),
  );

// No two in a row alike, the first being what text on its own gets
const word = [6, 8, 5, 9, 7].map((length) => zeros(length));
const words = [zeros(6, 5), zeros(5, 3), zeros(4, 8), zeros(7), zeros(5, 4, 5)];

/** `line` is a paragraph's, shorter in a `row` as lists say less in each. */
export const DUMMY = {
  text: words.map((_, i) => ({
    word: word[i]!,
    words: words[i]!,
    line: sentence([22, 17, 24, 15, 19][i]!, i * 5),
  })),
  row: words.map((_, i) => ({
    word: word[i]!,
    words: words[i]!,
    line: sentence([11, 12, 13, 10, 11][i]!, i * 5),
  })),
};

export type Dummy = (typeof DUMMY.text)[number];

export const WORDY = "h1 h2 h3 h4 h5 h6 li dt td th".split(" ");
export const LONG = ["p", "dd"];

export const dummyText = (nth: number, inRow: boolean): Dummy => {
  const all = inRow ? DUMMY.row : DUMMY.text;
  return all[nth % all.length]!;
};

/** Names the text for the `nth` place, counted from 0, to fill an empty element with whatever the stylesheet would pick. */
export const dummyName = (nth: number, inRow: boolean) =>
  inRow ? `row-${nth % DUMMY.row.length}` : `text-${nth % DUMMY.text.length}`;
