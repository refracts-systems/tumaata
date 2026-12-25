import { useLocation, useNavigate } from "@solidjs/router"
import * as Schema from "effect/Schema"
import { createMemo, createSignal, onSettled, Show, useContext } from "solid-js"
import DocumentDesigner from "../features/document-designer/index.tsx"
import { getAuthConfiguration, startLocalSession } from "./auth-client.ts"
import { ConnectedSessionRoute } from "./connected-route.tsx"
import { decodeRouteInput } from "./route-input.ts"
import { SessionContext } from "./session.ts"
import { initialDarkTheme, showTheme } from "./theme-preference.ts"

/** `?type=billing.customer_invoice&form=<id>` opens that form; without them the list shows. */
const RouteInput = Schema.Struct({
  type: Schema.String,
  form: Schema.String.check(Schema.isUUID()),
})

/** The session of the local profile, which asks nobody who they are. Null under any other profile. */
const localSession = async () => {
  const { profile } = await getAuthConfiguration()

  return profile === "transitional-local" ? startLocalSession() : null
}

export default function DocumentDesignerRoute() {
  const session = useContext(SessionContext)
  const location = useLocation()
  const navigate = useNavigate()

  const opened = createMemo(() => {
    const route = decodeRouteInput(RouteInput, location.search)

    return route === null ? null : { documentType: route.type, id: route.form }
  })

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
        {() => (
          <DocumentDesigner
            opened={opened()}
            onOpen={(form) =>
              // The list is not a step back: a form asks before unsaved changes are left.
              void navigate(
                form === null
                  ? location.pathname
                  : `${location.pathname}?type=${form.documentType}&form=${form.id}`,
                { replace: true },
              )
            }
          />
        )}
      </ConnectedSessionRoute>
    </Show>
  )
}
