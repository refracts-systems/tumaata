import { createSignal, onSettled, Show, useContext } from "solid-js"
import DocumentDesigner from "../features/document-designer/index.tsx"
import { getAuthConfiguration, startLocalSession } from "./auth-client.ts"
import { ConnectedSessionRoute } from "./connected-route.tsx"
import { SessionContext } from "./session.ts"
import { initialDarkTheme, showTheme } from "./theme-preference.ts"

/** The session of the local profile, which asks nobody who they are. Null under any other profile. */
const localSession = async () => {
  const { profile } = await getAuthConfiguration()

  return profile === "transitional-local" ? startLocalSession() : null
}

export default function DocumentDesignerRoute() {
  const session = useContext(SessionContext)
  const [mustSignIn, setMustSignIn] = createSignal(false)

  onSettled(() => {
    // The shell shows the theme everywhere else; this page stands without it.
    showTheme(initialDarkTheme())

    if (session.current() !== null) return
    let left = false

    void localSession()
      .catch(() => null)
      .then((started) => {
        if (left) return

        if (started === null) setMustSignIn(true)
        else session.replace(started.session, started.details)
      })

    return () => {
      left = true
    }
  })

  return (
    <Show
      when={session.current() !== null || mustSignIn()}
      fallback={
        <p role="status" aria-busy="true">
          Memuat…
        </p>
      }
    >
      <ConnectedSessionRoute title="Desain formulir" description="Masuk untuk merancang formulir.">
        {() => <DocumentDesigner />}
      </ConnectedSessionRoute>
    </Show>
  )
}
