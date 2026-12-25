import { onSettled } from "solid-js"
import DocumentDesigner from "../features/document-designer/index.tsx"
import { ConnectedSessionRoute } from "./connected-route.tsx"
import { initialDarkTheme, showTheme } from "./theme-preference.ts"

export default function DocumentDesignerRoute() {
  // The shell shows the theme everywhere else; this page stands without it.
  onSettled(() => showTheme(initialDarkTheme()))

  return (
    <ConnectedSessionRoute title="Desain formulir" description="Masuk untuk merancang formulir.">
      {() => <DocumentDesigner />}
    </ConnectedSessionRoute>
  )
}
