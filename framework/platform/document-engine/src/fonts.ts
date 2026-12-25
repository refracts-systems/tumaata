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
