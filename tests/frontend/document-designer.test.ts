import AxeBuilder from "@axe-core/playwright"
import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import type { Page } from "playwright"
import { builtApp, entranceFinished, fulfillJson, mockLocalAuth, openedDialog } from "./browser.ts"
import {
  legalEntityId,
  openForm,
  serveForms,
  tenantId,
  versionId,
} from "./document-designer-fixture.ts"

/** A point on the first page, in millimetres. */
const onPage = async (page: Page, x: number, y: number) => {
  const box = await page.locator("[data-page='1']").boundingBox()
  assert.isNotNull(box)
  const scale = box.width / 210

  return [box.x + x * scale, box.y + y * scale] as const
}

const violations = async (page: Page) =>
  (await new AxeBuilder({ page }).analyze()).violations.map(({ id, nodes }) => [id, nodes[0]?.html])

const checked = (page: Page) => page.getByText("Semua contoh tercetak utuh.").waitFor()

it.effect(
  "designs a form on the page that prints, and gives it to a legal entity",
  () =>
    Effect.gen(function* () {
      const { page, url, errors } = yield* builtApp

      yield* Effect.promise(async () => {
        const { saves, layouts, server } = await serveForms(page)
        await openForm(page, url)
        assert.strictEqual(await page.locator("html").getAttribute("lang"), "id")
        assert.deepStrictEqual(await violations(page), [])

        // A field dragged from the data panel lands between the parts it is dropped on.
        await page.getByRole("tab", { name: "Data" }).click()

        const field = await page
          .getByRole("button", { name: "Mata uang", exact: true })
          .boundingBox()

        assert.isNotNull(field)
        await page.mouse.move(field.x + 10, field.y + 10)
        await page.mouse.down()
        await page.mouse.move(...(await onPage(page, 60, 63)), { steps: 5 })
        await page.mouse.up()
        await checked(page)
        assert.strictEqual(
          await page.getByRole("combobox", { name: "Data", exact: true }).inputValue(),
          "currency",
        )

        // Undo and redo, then a save that carries the whole form.
        await page.keyboard.press("Control+z")
        assert.isTrue(await page.getByRole("button", { name: "Simpan", exact: true }).isDisabled())
        await page.keyboard.press("Control+y")
        await page.keyboard.press("Control+s")
        await page.getByText("Revisi 2").waitFor()
        assert.strictEqual(saves.length, 1)
        assert.strictEqual(saves[0]!.expectedRevision, 1)
        assert.include(JSON.stringify(saves[0]!.draft), '"field":"currency"')

        // The dialog closes on what was published, which the legal entity then prints with.
        await page.getByRole("button", { name: "Terbitkan" }).click()
        const publish = await openedDialog(page, "Terbitkan formulir ini?")
        assert.deepStrictEqual(await violations(page), [])
        await publish.getByRole("button", { name: "Terbitkan" }).click()
        await page.getByRole("button", { name: "Pakai untuk cetak" }).click()
        const use = await openedDialog(page, "Pakai untuk cetak")
        await use.getByRole("combobox", { name: "Entitas hukum" }).selectOption(legalEntityId)
        await use.getByRole("button", { name: "Pakai untuk cetak" }).click()
        await use.getByRole("status").waitFor()
        assert.include(JSON.stringify(layouts[0]), `"formVersionId":"${versionId}"`)
        await page.keyboard.press("Escape")

        // Somebody else saved first: nothing is lost, and the person is told.
        server.conflict = true
        await page.getByRole("textbox", { name: "Nama formulir" }).fill("Faktur baru")
        await page.keyboard.press("Control+s")
        await page.getByRole("alert").waitFor()
        assert.strictEqual(
          await page.getByRole("textbox", { name: "Nama formulir" }).inputValue(),
          "Faktur baru",
        )
      })

      assert.deepStrictEqual(errors, [])
    }),
  { timeout: 120_000 },
)

it.effect(
  "works with the keyboard, in both languages and themes, and on a phone",
  () =>
    Effect.gen(function* () {
      const { page, url, errors } = yield* builtApp

      yield* Effect.promise(async () => {
        await serveForms(page)
        await openForm(page, url)

        // The structure reaches every part without a pointer.
        await page.getByRole("tree", { name: "Struktur" }).focus()
        await page.keyboard.press("Home")
        const title = page.getByRole("treeitem", { name: /^FAKTUR/, selected: true })

        for (let step = 0; step < 20 && (await title.count()) === 0; step += 1) {
          await page.keyboard.press("ArrowDown")
        }

        assert.isTrue(await title.evaluate((row) => row === document.activeElement))
        await page.getByRole("textbox", { name: "Huruf: Indonesia" }).fill("TAGIHAN")
        await checked(page)
        await page.getByRole("treeitem", { name: /^TAGIHAN/ }).focus()
        await page.keyboard.press("Delete")
        await page.getByRole("treeitem", { name: /^TAGIHAN/ }).waitFor({ state: "detached" })
        assert.isTrue(
          await page.getByRole("tree").evaluate((tree) => tree === document.activeElement),
        )
        await page.keyboard.press("Control+z")
        await page.getByRole("treeitem", { name: /^TAGIHAN/ }).waitFor()

        await page.getByRole("button", { name: "English" }).click()
        await page.getByRole("heading", { name: "Properties" }).waitFor()
        assert.strictEqual(await page.locator("html").getAttribute("lang"), "en")
        await page.evaluate(() => {
          document.documentElement.dataset["theme"] = "dark"
        })
        await entranceFinished(page)
        assert.deepStrictEqual(await violations(page), [])

        await page.setViewportSize({ width: 390, height: 844 })
        assert.isTrue(
          await page.evaluate(() => document.documentElement.scrollWidth <= globalThis.innerWidth),
        )
        assert.deepStrictEqual(await violations(page), [])
      })

      assert.deepStrictEqual(errors, [])
    }),
  { timeout: 120_000 },
)

it.effect("opens at its own address without a sign-in screen under the local profile only", () =>
  Effect.gen(function* () {
    const { page, url, errors } = yield* builtApp

    yield* Effect.promise(async () => {
      await serveForms(page)
      await mockLocalAuth(page, "design-session", tenantId)
      const address = new URL("/document-designer", url).href
      const form = page.getByRole("button", { name: "Buka Faktur kami" })

      await page.goto(address)
      await form.waitFor()
      await page.reload()
      await form.waitFor()
      assert.strictEqual(await page.getByRole("link", { name: "Sign in" }).count(), 0)

      // An identity provider decides who somebody is, so nothing starts by itself.
      await page.route("**/api/auth/config", (route) =>
        fulfillJson(route, 200, {
          profile: "oidc",
          issuerUrl: "https://identity.example.test",
          clientId: "tumaata",
          authorizationEndpoint: "https://identity.example.test/authorize",
          tokenEndpoint: "https://identity.example.test/token",
          redirectUri: "https://erp.example.test/auth/callback",
          scopes: ["openid"],
        }),
      )
      await page.reload()
      await page.getByRole("link", { name: "Sign in" }).waitFor()
      assert.strictEqual(await form.count(), 0)
    })

    assert.deepStrictEqual(errors, [])
  }),
)
