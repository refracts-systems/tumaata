import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as TestClock from "effect/testing/TestClock"

import { BillFields, BillingCapabilities, BillListService } from "../../erp/modules/billing/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { AuthorizationDenied, RoleNotFound } from "../../framework/modules/authorization/mod.ts"
import {
  type ListCondition,
  ListConditionRefused,
} from "../../framework/modules/list-filters/mod.ts"
import {
  ListViewNameTaken,
  ListViewNotFound,
  ListViewService,
} from "../../framework/modules/list-views/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { grantsFor, seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

// [BIL-LIST-4] ADR-0288
it.effect.skipIf(databaseUrl === undefined)(
  "keeps views of the bill list for one person, for the company, and for one role",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)
        const [manager, buyer, clerk, visitor] = [uuidv7(), uuidv7(), uuidv7(), uuidv7()]

        // The buyer has the role "Pembelian", and "Lama" is a role that was removed.
        const [buying, removed] = yield* Effect.promise(async () => {
          for (const person of [manager, buyer]) {
            await client`insert into identity.user_accounts (id, email)
              values (${person}, ${`${person}@views.test`})`
            await client`insert into "authorization".tenant_memberships (user_account_id, tenant_id)
              values (${person}, ${tenantId})`
          }

          const [role] = await client<{ id: string }[]>`
            insert into "authorization".roles (tenant_id, name, created_by)
            values (${tenantId}, 'Pembelian', ${manager}) returning id`

          const [old] = await client<{ id: string }[]>`
            insert into "authorization".roles (tenant_id, name, created_by, removed_at, removed_by)
            values (${tenantId}, 'Lama', ${manager}, now(), ${manager}) returning id`

          await client`insert into "authorization".role_grants
            (tenant_id, role_id, user_account_id, reason, granted_by)
            values (${tenantId}, ${role!.id}, ${buyer}, 'Bagian pembelian', ${manager})`

          return [role!.id, old!.id] as const
        })

        const grants = [
          ...grantsFor(manager, tenantId, Object.values(BillingCapabilities)),
          ...grantsFor(buyer, tenantId, [BillingCapabilities.documentRead]),
          ...grantsFor(clerk, tenantId, [BillingCapabilities.documentRead]),
        ]

        yield* Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse("2026-12-20T03:00:00Z"))
          const views = yield* (yield* ListViewService).of("billing.supplier_bill")
          const bills = yield* BillListService
          const fields = yield* BillFields

          const as = (userAccountId: string) => ({
            principal: { userAccountId, sessionId: "views" },
            tenantId,
          })

          const read = (person: string) => views.list({ ...as(person), legalEntityId })

          const names = (person: string) =>
            read(person).pipe(
              Effect.map(({ views }) =>
                views.flatMap(({ name, origin }) => (name === null ? [] : [`${origin}: ${name}`])),
              ),
            )

          const large: ListCondition = {
            field: "total",
            operator: "above",
            value: "5000000",
            currency: "IDR",
          }

          const save = (
            person: string,
            name: string,
            more: {
              readonly viewId?: string
              readonly audience?: "own" | "company"
              readonly roleId?: string
              readonly conditions?: ReadonlyArray<ListCondition>
              readonly columns?: ReadonlyArray<string>
            } = {},
          ) => {
            const { viewId = uuidv7(), audience = "own", conditions = [large], ...view } = more

            return views.save({
              ...as(person),
              legalEntityId,
              viewId,
              view: { legalEntityId, audience, name, conditions, ...view },
            })
          }

          // ---- Tumaata's own views come first, and the first four stand above the list.
          const first = yield* read(clerk)
          const builtIn = ["unpaid", "overdue", "due_in_7_days", "held_when_posted"]
          assert.deepStrictEqual(
            first.views.map(({ id, origin, editable, problems }) => [
              id,
              origin,
              editable,
              problems.length,
            ]),
            builtIn.map((id) => [id, "tumaata", false, 0]),
          )
          assert.deepStrictEqual(first.pinned, builtIn)

          for (const { conditions } of first.views) {
            assert.lengthOf(
              (yield* bills.list({ ...as(clerk), legalEntityId, conditions })).documents,
              0,
            )
          }

          // ---- One's own view is nobody else's; one of the company is everybody's or a role's.
          const own = yield* save(clerk, " Tagihan besar ", { columns: ["number", "total"] })
          assert.deepInclude(own, { origin: "own", name: "Tagihan besar", editable: true })
          const ofCompany = yield* save(manager, "Semen", { audience: "company" })
          yield* save(manager, "Selisih", { audience: "company", roleId: buying })

          assert.deepStrictEqual(yield* names(clerk), ["company: Semen", "own: Tagihan besar"])
          assert.deepStrictEqual(yield* names(buyer), ["company: Selisih", "company: Semen"])
          assert.deepStrictEqual(yield* names(manager), ["company: Selisih", "company: Semen"])

          const seen = (yield* read(clerk)).views.slice(-2)
          assert.deepStrictEqual(
            seen.map(({ editable, columns }) => [editable, columns]),
            [
              [false, null],
              [true, ["number", "total"]],
            ],
          )

          // ---- The company's views need their capability, and somebody else's view is not there.
          const denied = yield* Effect.flip(save(clerk, "Untuk semua", { audience: "company" }))
          assert.instanceOf(denied, AuthorizationDenied)
          const remove = (person: string, viewId: string) => views.remove({ ...as(person), viewId })
          assert.instanceOf(yield* Effect.flip(remove(clerk, ofCompany.id)), AuthorizationDenied)
          assert.instanceOf(yield* Effect.flip(remove(manager, own.id)), ListViewNotFound)
          assert.instanceOf(
            yield* Effect.flip(save(manager, "Diambil", { viewId: own.id })),
            ListViewNotFound,
          )
          // A view of the company does not become somebody's own.
          assert.instanceOf(
            yield* Effect.flip(save(manager, "Milik saya", { viewId: ofCompany.id })),
            ListViewNotFound,
          )
          assert.instanceOf(yield* Effect.flip(read(visitor)), AuthorizationDenied)
          assert.instanceOf(yield* Effect.flip(save(visitor, "Intip")), AuthorizationDenied)
          assert.instanceOf(
            yield* Effect.flip(save(manager, "Lama", { audience: "company", roleId: removed })),
            RoleNotFound,
          )

          // ---- A name is used once by one person; the same id changes the view.
          assert.instanceOf(yield* Effect.flip(save(clerk, "tagihan BESAR")), ListViewNameTaken)
          yield* save(buyer, "Tagihan besar")
          yield* save(clerk, "Besar", { viewId: own.id })
          assert.deepStrictEqual(yield* names(clerk), ["company: Semen", "own: Besar"])

          // ---- Only what the list has can be saved.
          const refused = (more: Parameters<typeof save>[2]) =>
            Effect.flip(save(clerk, "Salah", more)).pipe(
              Effect.map((error) => {
                assert.instanceOf(error, ListConditionRefused)

                return [error.field, error.wrong] as const
              }),
            )

          assert.deepStrictEqual(yield* refused({ conditions: [{ ...large, currency: "USD" }] }), [
            "total",
            "value",
          ])
          assert.deepStrictEqual(
            yield* refused({ conditions: [{ field: "margin", operator: "filled" }] }),
            ["margin", "field"],
          )
          assert.deepStrictEqual(yield* refused({ columns: ["number", "margin"] }), [
            "margin",
            "field",
          ])

          // ---- A person pins at most four, in their own order, and a view that is gone leaves.
          const pin = (person: string, ...viewIds: ReadonlyArray<string>) =>
            views.pin({ ...as(person), viewIds })

          yield* pin(clerk, own.id, "overdue", ofCompany.id)
          assert.deepStrictEqual((yield* read(clerk)).pinned, [own.id, "overdue", ofCompany.id])
          yield* remove(manager, ofCompany.id)
          assert.deepStrictEqual((yield* read(clerk)).pinned, [own.id, "overdue"])
          assert.deepStrictEqual((yield* read(buyer)).pinned, builtIn)
          yield* pin(clerk)
          assert.deepStrictEqual((yield* read(clerk)).pinned, [])
          assert.isTrue(Exit.isFailure(yield* Effect.exit(pin(clerk, "a", "b", "c", "d", "e"))))

          // ---- A condition that stopped working is named, and the list refuses it as well.
          yield* fields.defineField({
            ...as(manager),
            key: "project",
            label: "Proyek",
            kind: "choice",
            choices: ["cikarang", "kapal"],
          })

          const project: ListCondition = {
            field: "custom.project",
            operator: "one_of",
            values: ["kapal"],
          }

          yield* save(clerk, "Proyek kapal", { conditions: [large, project] })
          yield* Effect.promise(
            () => client`delete from custom_fields.custom_field_definitions where key = 'project'`,
          )

          const broken = (yield* read(clerk)).views.find(({ name }) => name === "Proyek kapal")!
          assert.deepStrictEqual(
            broken.problems.map(({ field, wrong }) => [field, wrong]),
            [["custom.project", "field"]],
          )
          assert.instanceOf(
            yield* Effect.flip(
              bills.list({ ...as(clerk), legalEntityId, conditions: broken.conditions }),
            ),
            ListConditionRefused,
          )
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 120_000 },
)
