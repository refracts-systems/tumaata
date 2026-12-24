import { assert } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Predicate from "effect/Predicate"
import { chromium } from "playwright"
import type { Page, Route } from "playwright"
import { preview } from "vite"
import { inject } from "vitest"

import {
  ApiConflict,
  ApiForbidden,
  ApiNotFound,
  ApiServiceUnavailable,
  ApiUnauthorized,
} from "../../erp/runtime/api/api.ts"

const ApiErrorWire = Schema.Union([
  ApiUnauthorized,
  ApiForbidden,
  ApiNotFound,
  ApiConflict,
  ApiServiceUnavailable,
])

/** Wire body of a canonical HTTP API failure, encoded by the backend schema itself. */
export const unauthorizedBody = () =>
  Schema.encodeSync(ApiErrorWire)(new ApiUnauthorized({ code: "unauthorized" }))

export const forbiddenBody = () =>
  Schema.encodeSync(ApiErrorWire)(new ApiForbidden({ code: "forbidden" }))

export const notFoundBody = (code = "not_found") =>
  Schema.encodeSync(ApiErrorWire)(new ApiNotFound({ code }))

export const conflictBody = (code = "conflict") =>
  Schema.encodeSync(ApiErrorWire)(new ApiConflict({ code }))

export const serviceUnavailableBody = () =>
  Schema.encodeSync(ApiErrorWire)(new ApiServiceUnavailable({ code: "service_unavailable" }))

type MockLocalAuthOptions = Readonly<{
  memberships?: readonly {
    userAccountId: string
    tenantId: string
    status: "active" | "suspended"
  }[]
}>

export const mockLocalAuth = async (
  page: Page,
  token = "test-token",
  tenantId = "01900000-0000-7000-8000-000000000010",
  options: MockLocalAuthOptions = {},
) => {
  const userAccountId = "01900000-0000-7000-8000-000000000001"
  const membership = { userAccountId, tenantId, status: "active" as const }
  const memberships = options.memberships ?? [membership]
  await page.route("**/api/auth/config", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ profile: "transitional-local", scopes: [] }),
    }),
  )
  await page.route("**/api/auth/dev/login", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ token, expiresAt: "2026-09-14T00:00:00.000Z" }),
    }),
  )
  await page.route("**/api/auth/session", (route) => {
    const requestedTenantId = route.request().headers()["x-tenant-id"]

    const activeTenant =
      requestedTenantId === undefined
        ? memberships[0]
        : memberships.find((candidate) => candidate.tenantId === requestedTenantId)

    if (requestedTenantId !== undefined && activeTenant === undefined) {
      return route.fulfill({
        status: 403,
        contentType: "application/json",
        body: JSON.stringify(forbiddenBody()),
      })
    }

    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: { id: userAccountId, email: "tester@example.com", status: "active" },
        memberships,
        activeTenant: activeTenant ?? null,
        capabilities: [],
        legalEntityCapabilities: [],
        warehouseCapabilities: [],
      }),
    })
  })
}

export const connectToTenant = async (
  page: Page,
  url: string,
  token: string,
  tenantId: string,
  heading: string,
) => {
  await mockLocalAuth(page, token, tenantId)
  await page.goto(url)
  await page.getByRole("button", { name: "Sign in locally", exact: true }).click()
  // Sign-in finishes by replacing the route with the home page; a link clicked before that lands
  // is undone by the redirect, so wait for the home page first.
  await page.getByRole("heading", { name: "My work", exact: true }).waitFor()

  if (heading === "User accounts") {
    await page.getByRole("link", { name: "User accounts", exact: true }).click()
  }

  await page.getByRole("heading", { name: heading, exact: true }).waitFor()
}

export const builtApp = Effect.gen(function* () {
  // Built once per run by tests/frontend/global-setup.ts.
  const outDir = inject("webOutDir")

  if (outDir === undefined) {
    return yield* Effect.die("No shared web build; add this test to the frontend Vitest project")
  }

  const server = yield* Effect.acquireRelease(
    Effect.promise(() =>
      preview({
        configFile: false,
        root: "apps/web",
        build: { outDir },
        preview: { host: "127.0.0.1", port: 0, strictPort: true },
      }),
    ),
    (server) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve, reject) => {
            server.httpServer.close((error) => (error ? reject(error) : resolve()))
          }),
      ),
  )

  const address = server.httpServer.address()
  assert.isNotNull(address)
  assert.isNotString(address)

  if (!address || Predicate.isString(address)) {
    return yield* Effect.die("No preview TCP address")
  }

  const browser = yield* Effect.acquireRelease(
    Effect.promise(() => chromium.launch({ headless: true })),
    (browser) => Effect.promise(() => browser.close()),
  )

  const context = yield* Effect.acquireRelease(
    Effect.promise(() => browser.newContext({ viewport: { width: 1280, height: 900 } })),
    (context) => Effect.promise(() => context.close()),
  )

  const page = yield* Effect.promise(() => context.newPage())
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))

  return {
    page,
    context,
    browser,
    errors,
    outDir,
    url: `http://127.0.0.1:${address.port}`,
  }
})

/**
 * Waits for a dialog's entrance to finish. A scan taken during the fade reads half-transparent
 * text, and the focus trap moves focus to the first control while the dialog is still entering, so
 * a key pressed too early lands on the wrong element. A cancelled animation (the previous dialog
 * closing) rejects `finished`, so settle instead.
 */
export const entranceFinished = (page: Page) =>
  page.evaluate(() =>
    Promise.allSettled(document.getAnimations().map((animation) => animation.finished)).then(
      () => true,
    ),
  )

/**
 * Returns the named dialog once it is open and its entrance has finished, so typing and key
 * presses land inside it rather than where the focus trap is still moving focus from.
 */
export const openedDialog = async (page: Page, name: string) => {
  const dialog = page.getByRole("dialog", { name })
  await dialog.waitFor()
  await entranceFinished(page)

  return dialog
}

/** Opens the workspace's "More actions" menu and selects one of its commands. */
export const chooseMoreAction = async (page: Page, name: string) => {
  await page.getByRole("button", { name: "More actions", exact: true }).click()
  await page.getByRole("menuitem", { name, exact: true }).click()
}

export const fulfillJson = <Body>(route: Route, status: number, body: Body) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })

export type RouteHandler = (route: Route) => Promise<void>

/** Answers each `METHOD /path` of the API from a table; any other request gets a 404. */
export const mockRoutes = (page: Page, table: Readonly<Record<string, RouteHandler>>) =>
  page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, "")
    const handler = table[`${route.request().method()} ${path}`]

    return handler === undefined
      ? fulfillJson(route, 404, { code: "unexpected_test_request" })
      : handler(route)
  })
