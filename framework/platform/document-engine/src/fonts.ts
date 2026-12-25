import type {
  FormTemplate,
  TemplateNode,
  TextStyle,
} from "../../../foundation/document-template/mod.ts"

type Family = TextStyle["font"]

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
} as const satisfies Record<Family, ReadonlyArray<string>>

const fontsOfNode = (node: TemplateNode): ReadonlyArray<Family | undefined> => [
  node.text?.font,
  ...(node.kind === "field" ? [node.labelText?.font] : []),
  ...(node.kind === "table"
    ? [node.header?.text?.font, ...node.columns.map((column) => column.text?.font)]
    : []),
  ...(node.kind === "group" ? node.children.flatMap(fontsOfNode) : []),
]

/** The families a template needs. Sans always is one: it prints the status mark. */
export const familiesOf = (template: FormTemplate): ReadonlySet<Family> => {
  const nodes = template.sections.flatMap((section) => [
    ...section.children,
    ...section.masters.flatMap((master) => master.children),
  ])

  const named = [
    template.text?.font,
    ...template.styles.map((style) => style.text.font),
    ...nodes.flatMap(fontsOfNode),
  ]

  return new Set<Family>(["sans", ...named.filter((family) => family !== undefined)])
}
