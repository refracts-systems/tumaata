import type { FontFamily } from "../../../foundation/document-template/mod.ts"

/** The files of each family a template can use, in `@expo-google-fonts`. All are SIL OFL 1.1. */
export const fontFiles = {
  sans: [
    "noto-sans/400Regular/NotoSans_400Regular.ttf",
    "noto-sans/700Bold/NotoSans_700Bold.ttf",
    "noto-sans/400Regular_Italic/NotoSans_400Regular_Italic.ttf",
    "noto-sans/700Bold_Italic/NotoSans_700Bold_Italic.ttf",
  ],
  serif: [
    "noto-serif/400Regular/NotoSerif_400Regular.ttf",
    "noto-serif/700Bold/NotoSerif_700Bold.ttf",
    "noto-serif/400Regular_Italic/NotoSerif_400Regular_Italic.ttf",
    "noto-serif/700Bold_Italic/NotoSerif_700Bold_Italic.ttf",
  ],
  mono: [
    "noto-sans-mono/400Regular/NotoSansMono_400Regular.ttf",
    "noto-sans-mono/700Bold/NotoSansMono_700Bold.ttf",
  ],
} as const satisfies Record<FontFamily, ReadonlyArray<string>>

/**
 * The fonts for the scripts that `fontFiles` lacks (ADR-0287). The engine takes the first added font
 * that has a character, so their order decides whose shape a Chinese character gets.
 */
const scriptFonts = [
  {
    // Also the Arabic comma, digits, and vowel signs, which other scripts share.
    needs: /\p{Script_Extensions=Arabic}/u,
    files: [
      "noto-sans-arabic/400Regular/NotoSansArabic_400Regular.ttf",
      "noto-sans-arabic/700Bold/NotoSansArabic_700Bold.ttf",
    ],
  },
  {
    needs: /[\p{Script=Hiragana}\p{Script=Katakana}]/u,
    files: [
      "noto-sans-jp/400Regular/NotoSansJP_400Regular.ttf",
      "noto-sans-jp/700Bold/NotoSansJP_700Bold.ttf",
    ],
  },
  {
    needs: /\p{Script=Hangul}/u,
    files: [
      "noto-sans-kr/400Regular/NotoSansKR_400Regular.ttf",
      "noto-sans-kr/700Bold/NotoSansKR_700Bold.ttf",
    ],
  },
  {
    // With the punctuation and full-width letters of East Asia, which belong to no script.
    needs: /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u,
    files: [
      "noto-sans-sc/400Regular/NotoSansSC_400Regular.ttf",
      "noto-sans-sc/700Bold/NotoSansSC_700Bold.ttf",
    ],
  },
] as const

/** The font files the characters of a text need beyond `fontFiles`; most documents need none. */
export const scriptFontFiles = (text: string): ReadonlyArray<string> =>
  scriptFonts.flatMap(({ needs, files }) => (needs.test(text) ? files : []))

/** Every font file the engine can ask for, which a build must carry. */
export const allFontFiles: ReadonlyArray<string> = [
  ...Object.values(fontFiles).flat(),
  ...scriptFonts.flatMap(({ files }) => files),
]
