import { createRouter, useLocation, useNavigate } from "@solidjs/router"
import type { JSX } from "@solidjs/web"
import { createSignal, For, lazy, Loading, onSettled, Show, useContext } from "solid-js"
import type { AuthSession } from "../shared/contracts/generated/auth.ts"
import type { Session } from "../shared/session.ts"
import { layout } from "../ui/foundations/layout.ts"
import { Icon, type IconName } from "../ui/icons/index.ts"
import { OperationalWorkspace } from "../ui/patterns/operational-workspace.tsx"
import { AuthCallback } from "./auth-callback.tsx"
import { AuthClientFailure, getAuthSession } from "./auth-client.ts"
import { ConnectedSessionRoute } from "./connected-route.tsx"
import { Connection } from "./connection.tsx"
import { moduleRoutes, moduleWorkspaces } from "./routes.gen.ts"
import {
  type AuthenticatedUser,
  type Capability,
  SessionContext,
  type TenantOption,
} from "./session.ts"
import { ApplicationShell } from "./shell.tsx"

const AccessRoute = lazy(() => import("./access-route.tsx"))
const AccountsRoute = lazy(() => import("./accounts-route.tsx"))
const ApprovalsRoute = lazy(() => import("./approvals-route.tsx"))
const DocumentDesignerRoute = lazy(() => import("./document-designer-route.tsx"))
const Dermaga = lazy(() => import("../features/approvals/dermaga.tsx"))
const OpenSituations = lazy(() => import("../features/situations/open-situations.tsx"))

/** Fills the window by itself, without the application shell (ADR-0235). */
const standalone = "/document-designer"

const workspaceDirectory: readonly Readonly<{
  href: string
  label: string
  description: string
  icon: IconName
}>[] = [
  ...moduleWorkspaces,
  {
    href: "/approvals",
    label: "Approvals",
    description: "Requests waiting for a decision.",
    icon: "status.success",
  },
  {
    href: standalone,
    label: "Form design",
    description: "How printed invoices and purchase orders look.",
    icon: "action.print",
  },
  {
    href: "/user-accounts",
    label: "User accounts",
    description: "People who can sign in to this tenant.",
    icon: "navigation.user-accounts",
  },
  {
    href: "/access",
    label: "Access",
    description: "Memberships and capability grants.",
    icon: "navigation.access",
  },
]

function HomeRoute() {
  const session = useContext(SessionContext)

  return (
    <Show when={session.current()} fallback={<Connection />}>
      <OperationalWorkspace
        title="My work"
        description={<p>Connected workspaces for this tenant.</p>}
      >
        <ConnectedSessionRoute
          title="My work"
          description="Connect a valid session to see what is waiting for you."
        >
          {() => (
            <Loading
              fallback={
                <p role="status" aria-busy="true">
                  Loading what is waiting for you…
                </p>
              }
            >
              <Dermaga />
              <Show when={session.user()} keyed>
                {(user) => <OpenSituations userId={user.id} />}
              </Show>
            </Loading>
          )}
        </ConnectedSessionRoute>
        <section class={layout.stack} aria-labelledby="available-workspace-heading">
          <h2 id="available-workspace-heading">Available workspaces</h2>
          <p class={layout.workspaceDescription}>
            Choose a workspace to work with records and processes linked to this tenant.
          </p>
          <ul class={layout.directoryList}>
            <For each={workspaceDirectory}>
              {(entry) => (
                <li>
                  <a href={entry.href} class={layout.directoryCard}>
                    <span class={layout.directoryIcon}>
                      <Icon name={entry.icon} size="md" />
                    </span>
                    <span class={layout.directoryTitle}>{entry.label}</span>
                    <span class={layout.directoryDescription}>{entry.description}</span>
                  </a>
                </li>
              )}
            </For>
          </ul>
        </section>
      </OperationalWorkspace>
    </Show>
  )
}

function NotFound() {
  return (
    <section class={layout.stack}>
      <h1>Page not found</h1>
      <p>The requested workspace is not registered in this application.</p>
      <a href="/">Return to My work</a>
    </section>
  )
}

function SessionRecovery() {
  const session = useContext(SessionContext)
  const navigate = useNavigate()
  onSettled(() => {
    const recover = () => {
      session.replace(null)
      navigate("/login", { replace: true })
    }

    globalThis.addEventListener("tumaata:unauthorized", recover)

    return () => globalThis.removeEventListener("tumaata:unauthorized", recover)
  })

  return null
}

function Frame(props: { readonly children: JSX.Element }) {
  const location = useLocation()

  return (
    <Show
      when={location.pathname === standalone}
      fallback={<ApplicationShell>{props.children}</ApplicationShell>}
    >
      {props.children}
    </Show>
  )
}

// The router preloads no link unless a strategy is passed, so none is.
const Router = createRouter({
  routes: [
    { path: "/", component: HomeRoute },
    { path: "/login", component: Connection },
    { path: "/auth/callback", component: AuthCallback },
    { path: "/approvals", component: ApprovalsRoute },
    { path: "/user-accounts", component: AccountsRoute },
    { path: "/user-accounts/:id", component: AccountsRoute },
    { path: "/access", component: AccessRoute },
    { path: "/access/:id", component: AccessRoute },
    { path: standalone, component: DocumentDesignerRoute },
    ...moduleRoutes,
    { path: "*missing", component: NotFound },
  ],
})

export function App() {
  const [session, setSession] = createSignal<Session | null>(null)
  const [user, setUser] = createSignal<AuthenticatedUser | null>(null)
  const [tenants, setTenants] = createSignal<readonly TenantOption[]>([])
  const [capabilities, setCapabilities] = createSignal<readonly Capability[]>([])
  let sessionGeneration = 0

  const replace = (next: Session | null, details?: AuthSession) => {
    sessionGeneration++
    setSession(next)

    if (next === null || details === undefined) {
      setUser(null)
      setTenants([])
      setCapabilities([])
    } else {
      setUser(details.user)
      setTenants(details.memberships)
      setCapabilities(details.capabilities)
    }
  }

  const selectTenant = async (tenantId: string) => {
    if (!tenants().some((tenant) => tenant.tenantId === tenantId)) return
    const current = session()
    const generation = ++sessionGeneration

    if (current === null || current.tenantId === tenantId) return

    const details = await getAuthSession(current.token, tenantId).catch((error) => {
      if (
        generation === sessionGeneration &&
        error instanceof AuthClientFailure &&
        error.kind === "unauthorized"
      ) {
        globalThis.dispatchEvent(new Event("tumaata:unauthorized"))
      }

      return null
    })

    if (generation !== sessionGeneration || details?.activeTenant?.tenantId !== tenantId) return
    replace({ ...current, tenantId }, details)
  }

  return (
    <SessionContext
      value={{ current: session, user, tenants, capabilities, replace, selectTenant }}
    >
      <Router>
        {(props) => (
          <>
            <SessionRecovery />
            <Frame>{props.children}</Frame>
          </>
        )}
      </Router>
    </SessionContext>
  )
}
