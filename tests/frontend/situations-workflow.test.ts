import { AxeBuilder } from "@axe-core/playwright"
import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import type { Route } from "playwright"
import type { Situation } from "../../apps/web/src/shared/contracts/generated/situations.ts"
import { byUrgency } from "../../apps/web/src/features/situations/service.ts"
import {
  builtApp,
  conflictBody,
  connectToTenant,
  forbiddenBody,
  fulfillJson,
  mockRoutes,
} from "./browser.ts"

const tenantId = "01900000-0000-7000-8000-000000000010"

// The account that mockLocalAuth signs in.
const userId = "01900000-0000-7000-8000-000000000001"
const otherId = "01900000-0000-7000-8000-000000000002"
const invoiceId = "01900000-0000-7000-8000-000000000020"
const billId = "01900000-0000-7000-8000-000000000021"

const situation = (id: number, fields: Partial<Situation>): Situation => ({
  id: `01900000-0000-7000-8000-0000000001${String(id).padStart(2, "0")}`,
  tenantId,
  legalEntityId: "01900000-0000-7000-8000-000000000030",
  type: "receivable_overdue",
  flow: "order_to_cash",
  subjectType: "billing.customer_invoice",
  subjectId: invoiceId,
  severity: "medium",
  ownerId: null,
  escalationLevel: 0,
  escalationDueAt: null,
  detectedAt: "2026-12-10T05:00:00.000Z",
  resolvedAt: null,
  ...fields,
})

const overdue = situation(1, {})
const mismatch = situation(2, { type: "bill_mismatch", subjectId: billId, severity: "high" })
const taken = situation(3, { ownerId: otherId, type: "approval_waiting" })

const stepFor = (
  { id, type, subjectType, subjectId, severity, detectedAt }: typeof overdue,
  messageCode: string,
  targetType: string,
) => ({
  situationId: id,
  messageCode: `situations.next_step.${messageCode}`,
  target: { type: targetType, id: subjectId },
  basis: { type, subjectType, subjectId, severity, detectedAt },
})

it("puts the most severe situation first, then the longest open", () => {
  const at = (severity: "low" | "medium" | "high", day: string) => ({
    severity,
    detectedAt: `2026-12-${day}T05:00:00.000Z`,
  })

  assert.deepEqual(
    [at("low", "01"), at("high", "09"), at("medium", "03"), at("high", "02")].toSorted(byUrgency),
    [at("high", "02"), at("high", "09"), at("medium", "03"), at("low", "01")],
  )
})

it.effect(
  "suggests a next step, takes a situation, and explains why taking is refused",
  () =>
    Effect.gen(function* () {
      const { page, url, errors } = yield* builtApp
      const asked: unknown[] = []
      const assigned: unknown[] = []
      let owner: string | null = null
      let refusal: string | undefined = "OwnerNotEligible"

      yield* Effect.promise(async () => {
        await mockRoutes(page, {
          "GET /approvals/requests": (route) => fulfillJson(route, 200, []),
          "GET /accounting/configurations": (route) => fulfillJson(route, 200, []),
          "GET /situations": (route) =>
            fulfillJson(route, 200, [{ ...overdue, ownerId: owner }, mismatch, taken]),
          // The bill gets no suggestion, as when the person may not read its subject.
          "POST /situations/next-steps": (route) => {
            asked.push(route.request().postDataJSON())

            return fulfillJson(route, 200, [
              stepFor(overdue, "open_overdue_invoice", "billing.customer_invoice"),
            ])
          },
          "POST /situations/assign": (route) => {
            assigned.push(route.request().postDataJSON())

            if (refusal !== undefined) return fulfillJson(route, 409, conflictBody(refusal))

            owner = userId

            return fulfillJson(route, 200, [{ ...overdue, ownerId: owner }])
          },
        })

        await connectToTenant(page, url, "situations-session", tenantId, "My work")
        await page.getByText("2 open situations").waitFor()
        assert.deepEqual(asked, [{ situationIds: [mismatch.id, overdue.id] }])

        const bill = page.getByRole("article", { name: "Supplier bill differs from the receipt" })
        const invoice = page.getByRole("article", { name: "Invoice past its due date" })
        await bill.waitFor()
        assert.equal(await page.getByText("Approval waiting too long").count(), 0)

        // No suggestion means no suggestion block, while the situation can still be taken.
        assert.equal(await bill.getByText("Suggestion:").count(), 0)
        assert.equal(await bill.getByRole("link").count(), 0)
        await bill.getByRole("button", { name: "Take it", exact: true }).waitFor()

        await invoice.getByText("Why suggested?").click()
        await invoice.getByText('Fixed rule for "Invoice past its due date".').waitFor()
        assert.deepEqual(
          (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze()).violations,
          [],
        )

        // Everything is reachable by keyboard alone, and a refusal leaves the situation open.
        const take = invoice.getByRole("button", { name: "Take it", exact: true })
        await take.focus()
        await page.keyboard.press("Enter")
        await page.getByText("You cannot take situations").waitFor()
        await take.waitFor()

        refusal = "SituationAlreadyOwned"
        await take.click()
        await page.getByText("Someone else has already taken this situation.").waitFor()

        refusal = undefined
        await take.click()
        await invoice.getByText("Taken by you", { exact: true }).waitFor()
        assert.equal(await take.count(), 0)
        assert.equal(
          await page.evaluate(() => document.activeElement?.textContent),
          "Invoice past its due date",
        )

        const payload = { situationIds: [overdue.id], ownerId: userId }
        assert.deepEqual(assigned, [payload, payload, payload])

        // Following the suggestion opens a screen and writes nothing.
        const writes: string[] = []
        page.on("request", (request) => {
          if (request.method() !== "GET") writes.push(request.url())
        })
        await invoice.getByRole("link", { name: "Open the overdue invoice", exact: true }).click()
        await page.waitForURL(`**/billing/${invoiceId}`)
        await page.getByRole("heading", { name: "Billing", exact: true }).waitFor()
        assert.deepEqual(writes, [])
      })

      assert.deepEqual(errors, [])
    }),
  { timeout: 120_000 },
)

it.effect(
  "recovers from a failed load, and shows nothing to a person who may not read situations",
  () =>
    Effect.gen(function* () {
      const { page, url, errors } = yield* builtApp

      const answers = {
        fail: (route: Route) => fulfillJson(route, 500, { code: "internal_error" }),
        many: (route: Route) =>
          fulfillJson(
            route,
            200,
            Array.from({ length: 7 }, (_, index) => situation(index + 10, {})),
          ),
        forbidden: (route: Route) => fulfillJson(route, 403, forbiddenBody()),
      }

      let answer: keyof typeof answers = "fail"

      yield* Effect.promise(async () => {
        await mockRoutes(page, {
          "GET /approvals/requests": (route) => fulfillJson(route, 200, []),
          "GET /situations": (route) => answers[answer](route),
          "POST /situations/next-steps": (route) => fulfillJson(route, 200, []),
        })

        await connectToTenant(page, url, "situations-recovery", tenantId, "My work")
        await page.getByRole("alert").waitFor()
        answer = "many"
        await page.getByRole("button", { name: "Try loading situations again" }).click()

        await page.getByText("7 open situations").waitFor()
        assert.equal(await page.getByRole("article").count(), 5)
        await page.getByRole("button", { name: "Show all 7 situations", exact: true }).click()
        assert.equal(await page.getByRole("article").count(), 7)

        answer = "forbidden"
        // At 200% zoom a 1280px window is 640px wide, and nothing runs off the screen.
        await page.setViewportSize({ width: 640, height: 450 })
        assert.isAtMost(
          await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          ),
          0,
        )

        const refused = page.waitForResponse("**/api/situations?**")
        await connectToTenant(page, url, "situations-forbidden", tenantId, "My work")
        await refused
        await page.getByText("Nothing is waiting for your decision.").waitFor()
        await page.getByText("Loading situations…").waitFor({ state: "detached" })
        assert.equal(await page.getByRole("heading", { name: "Situations" }).count(), 0)
        assert.equal(await page.getByRole("alert").count(), 0)
      })

      assert.deepEqual(errors, [])
    }),
  { timeout: 120_000 },
)
