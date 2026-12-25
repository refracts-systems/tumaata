import type { FontFamily } from "../../../../../framework/foundation/document-template/mod.ts"
import mono from "@expo-google-fonts/noto-sans-mono/400Regular/NotoSansMono_400Regular.ttf?url"
import monoBold from "@expo-google-fonts/noto-sans-mono/700Bold/NotoSansMono_700Bold.ttf?url"
import sans from "@expo-google-fonts/noto-sans/400Regular/NotoSans_400Regular.ttf?url"
import sansItalic from "@expo-google-fonts/noto-sans/400Regular_Italic/NotoSans_400Regular_Italic.ttf?url"
import sansBold from "@expo-google-fonts/noto-sans/700Bold/NotoSans_700Bold.ttf?url"
import sansBoldItalic from "@expo-google-fonts/noto-sans/700Bold_Italic/NotoSans_700Bold_Italic.ttf?url"
import serif from "@expo-google-fonts/noto-serif/400Regular/NotoSerif_400Regular.ttf?url"
import serifItalic from "@expo-google-fonts/noto-serif/400Regular_Italic/NotoSerif_400Regular_Italic.ttf?url"
import serifBold from "@expo-google-fonts/noto-serif/700Bold/NotoSerif_700Bold.ttf?url"
import serifBoldItalic from "@expo-google-fonts/noto-serif/700Bold_Italic/NotoSerif_700Bold_Italic.ttf?url"

/** The files of `fontFiles` as the build serves them. A family is fetched when a page needs it. */
export const fontUrls: Record<FontFamily, ReadonlyArray<string>> = {
  sans: [sans, sansBold, sansItalic, sansBoldItalic],
  serif: [serif, serifBold, serifItalic, serifBoldItalic],
  mono: [mono, monoBold],
}
