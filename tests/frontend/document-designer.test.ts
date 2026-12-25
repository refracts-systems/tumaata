import AxeBuilder from "@axe-core/playwright"
import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import type { Page } from "playwright"
import { builtApp, entranceFinished, fulfillJson, mockLocalAuth, openedDialog } from "./browser.ts"
import {
  legalEntityId,
  openForm,
  serveForms,
  serveSimpleForm,
  simpleAddress,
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

it.effect(
  "has a workbench of menus, tools, master pages, and reports",
  () =>
    Effect.gen(function* () {
      const { page, url, errors } = yield* builtApp

      yield* Effect.promise(async () => {
        const { saves } = await serveForms(page)
        await openForm(page, url)
        const tree = page.getByRole("tree", { name: "Struktur" })
        const chosen = tree.getByRole("treeitem", { selected: true })
        const tool = (name: string) => page.getByRole("button", { name, exact: true })
        const openTab = (name: string) => page.getByRole("tab", { name, exact: true }).click()

        // An area drawn over a page chooses what lies in it, and the tools change it all at once.
        await page.mouse.move(...(await onPage(page, 100, 45)))
        await page.mouse.down()
        await page.mouse.move(...(await onPage(page, 199, 62)), { steps: 5 })
        await page.mouse.up()
        await chosen.first().waitFor()
        await tree.getByRole("treeitem", { name: /^FAKTUR/ }).click()
        assert.strictEqual(await tool("Tebal").getAttribute("aria-pressed"), "true")
        await tool("Tebal").click()
        assert.strictEqual(await tool("Tebal").getAttribute("aria-pressed"), "false")

        // A copy keeps its look. The same keys copy words while a person types.
        await tree.getByRole("treeitem", { name: /^FAKTUR/ }).focus()
        await page.keyboard.press("Control+c")
        await page.keyboard.press("Control+v")
        await tree
          .getByRole("treeitem", { name: /^FAKTUR/ })
          .nth(1)
          .waitFor()
        await openTab("Riwayat")
        await page.getByRole("button", { name: "1. Dibuka" }).click()
        assert.strictEqual(await tree.getByRole("treeitem", { name: /^FAKTUR/ }).count(), 1)
        assert.isTrue(await tool("Simpan").isDisabled())

        // On a master page an object stands at a fixed place, and a near corner moves it.
        await openTab("Halaman induk")
        await tool("Kotak").click()
        const left = page.getByRole("toolbar", { name: "Alat susun" })
        await left.waitFor()
        const x = page.getByRole("group", { name: "Tempat dan ukuran" }).getByLabel("X (mm)")
        assert.strictEqual(await x.inputValue(), "10")
        const corner = await page.locator("[data-handle='top_left']").boundingBox()
        assert.isNotNull(corner)
        await page.mouse.move(corner.x + 5, corner.y + 5)
        await page.mouse.down()
        await page.mouse.move(corner.x + 60, corner.y + 30, { steps: 5 })
        await page.mouse.up()
        assert.isAbove(Number(await x.inputValue()), 10)
        await openTab("Masalah")
        await checked(page)
        assert.deepStrictEqual(await violations(page), [])

        // A part that is kept back stays in the form, and the menus reach every command by name.
        await page.getByRole("menuitem", { name: "Edit" }).click()
        await page.getByRole("menuitemcheckbox", { name: "Jangan cetak" }).click()
        await page.keyboard.press("Control+s")
        await page.getByText("Revisi 2").waitFor()
        assert.include(JSON.stringify(saves[0]!.draft), '"hidden":true')

        // The other desks and docks.
        for (const name of ["Blok", "Urutan baca", "Ikatan", "Paragraf", "Tempat", "Sumber"]) {
          await openTab(name)
        }

        await page.getByText('"kind": "group"').first().waitFor()
        assert.deepStrictEqual(await violations(page), [])
        await openTab("Bingkai")
        await openTab("Pratinjau PDF")
        await page.getByRole("link", { name: "Unduh PDF" }).waitFor()
        assert.deepStrictEqual(await violations(page), [])
      })

      assert.deepStrictEqual(errors, [])
    }),
  { timeout: 120_000 },
)

it.effect(
  "sets a simple form on its page, and goes on to an advanced one that does not lead back",
  () =>
    Effect.gen(function* () {
      const { page, url, errors } = yield* builtApp

      yield* Effect.promise(async () => {
        const { saves, made } = await serveSimpleForm(page)
        await mockLocalAuth(page, "design-session", tenantId)
        await page.goto(new URL(simpleAddress, url).href)
        await checked(page)
        assert.deepStrictEqual(await violations(page), [])

        // A block is set where it stands, and its place in the order follows the arrow keys.
        const title = page.getByRole("button", { name: "Judul dokumen", exact: true })
        await title.click()
        const tools = page.getByRole("group", { name: "Judul dokumen", exact: true })
        await tools.getByRole("textbox").first().fill("TAGIHAN")
        await page.keyboard.press("Escape")
        assert.isTrue(await title.evaluate((button) => button === document.activeElement))

        const columns = () =>
          page
            .locator("button[data-part^='columns.']")
            .evaluateAll((all) => all.map((one) => one.getAttribute("data-part")))

        const [first, second] = await columns()
        await page.locator(`button[data-part='${second}']`).focus()
        await page.keyboard.press("ArrowLeft")
        await page.waitForFunction(
          (part) =>
            document.querySelector("button[data-part^='columns.']")?.getAttribute("data-part") ===
            part,
          second,
        )
        assert.deepStrictEqual((await columns()).slice(0, 2), [second, first])

        // The whole form as text: a wrong one says why, and a right one can be undone.
        await page.getByRole("button", { name: "Isi formulir (JSON)" }).click()
        const source = await openedDialog(page, "Isi formulir (JSON)")
        const text = source.getByRole("textbox")
        const form = JSON.parse(await text.inputValue())
        assert.strictEqual(form.title.id, "TAGIHAN")
        await text.fill(JSON.stringify({ ...form, words: "ya" }))
        await source.getByRole("button", { name: "Terapkan" }).click()
        assert.include(await source.getByRole("alert").innerText(), "words")
        assert.deepStrictEqual(await violations(page), [])
        await text.fill(JSON.stringify({ ...form, look: { ...form.look, style: "band" } }))
        await source.getByRole("button", { name: "Terapkan" }).click()
        await source.waitFor({ state: "detached" })
        await checked(page)

        // Going on saves first, then opens a new form on the workbench.
        await page.getByRole("button", { name: "Lanjutkan ke versi lengkap" }).click()
        const develop = await openedDialog(page, "Buat versi lengkap dari formulir ini?")
        await develop.getByRole("textbox").fill("Faktur toko rinci")
        await develop.getByRole("button", { name: "Buat versi lengkap" }).click()
        await page.getByRole("tree", { name: "Struktur" }).waitFor()
        assert.deepStrictEqual(made, ["Faktur toko rinci"])
        assert.strictEqual(saves[0]!.draft.title.id, "TAGIHAN")
        assert.strictEqual(saves[0]!.draft.look.style, "band")
        await page.getByText("Kerangka dari Faktur toko, revisi 2").waitFor()
        await page.getByRole("treeitem", { name: /^TAGIHAN/ }).waitFor()
        assert.strictEqual(await page.getByText("Sederhana", { exact: true }).count(), 0)
        await checked(page)

        // The list keeps the simple form, with the advanced one below it.
        await page.getByRole("menuitem", { name: "Berkas" }).click()
        await page.getByRole("menuitem", { name: "Semua formulir" }).click()
        await page.getByRole("button", { name: "Buka Faktur toko rinci" }).waitFor()
        const rows = await page.getByRole("rowheader").allInnerTexts()
        assert.deepStrictEqual(rows, ["Faktur toko", "Faktur toko rinci"])
        assert.deepStrictEqual(await violations(page), [])

        // In the dark, on a phone, and in English.
        await page.getByRole("button", { name: "Buka Faktur toko", exact: true }).click()
        await checked(page)
        await page.evaluate(() => {
          document.documentElement.dataset["theme"] = "dark"
        })
        await page.setViewportSize({ width: 390, height: 844 })
        await page.getByRole("button", { name: "English" }).click()
        await page.getByRole("button", { name: "Document title", exact: true }).click()
        await entranceFinished(page)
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
