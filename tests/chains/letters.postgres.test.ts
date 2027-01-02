import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { DocumentsService } from "../../erp/modules/documents/mod.ts"
import {
  PartyCapabilities,
  PartyContactService,
  PartyService,
} from "../../erp/modules/party/mod.ts"
import { SalesCapabilities, SalesDocumentService } from "../../erp/modules/sales/mod.ts"
import { runExtensionMigrations } from "../../erp/runtime/migrator/extensions.ts"
import { HelpdeskCapabilities, HelpdeskService } from "../../extensions/helpdesk/mod.ts"
import { AuthorizationCapabilities } from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { makeKey } from "../support/application-key.ts"
import { seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

const scopes = [PartyCapabilities.partyRead, SalesCapabilities.customerRead]

// ADR-0317: what a mail client asks when a letter is open. [HD-SRC-1]
it.live.skipIf(databaseUrl === undefined)(
  "knows who wrote a letter, and makes one ticket of it",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { applications, authorization, roles, tenantId, people, allow, as } =
          yield* accessFixture(client, ["admin", "sari", "budi", "seller", "stranger"])

        yield* runExtensionMigrations(client)
        yield* allow(people.admin, [
          AuthorizationCapabilities.capabilityGrant,
          AuthorizationCapabilities.roleAssign,
          AuthorizationCapabilities.roleConfigure,
          ...Object.values(HelpdeskCapabilities),
          ...Object.values(PartyCapabilities),
          ...Object.values(SalesCapabilities),
        ])
        yield* allow(people.sari, [...scopes, HelpdeskCapabilities.ticketCreate])
        yield* allow(people.budi, [HelpdeskCapabilities.ticketCreate])

        const admin = as(people.admin)

        const entity = (name: string) =>
          Effect.promise(() => seedLegalEntity(client, tenantId, name)).pipe(
            Effect.map(({ legalEntityId }) => legalEntityId),
          )

        const jakarta = yield* entity("PT Jakarta")
        const medan = yield* entity("PT Medan")

        const role = yield* roles.create({
          ...admin,
          name: "Penjual",
          capabilities: [SalesCapabilities.customerRead],
        })

        yield* roles.grant({
          ...admin,
          roleId: role.id,
          userAccountId: people.seller,
          legalEntityId: medan,
          reason: "Jabatan",
        })

        const key = yield* makeKey("a")
        const wanted = [...scopes, HelpdeskCapabilities.ticketCreate]

        const install = (id: string) =>
          applications.install({
            ...admin,
            manifest: {
              id,
              version: "1.0.0",
              name: "Surat",
              scopes: wanted,
              forPeople: { scopes: wanted },
              keys: [key.published],
            },
            approvedScopes: [],
            legalEntityIds: null,
            reason: "Surat dari pelanggan",
          })

        const mail = yield* install("surat")
        const otherMail = yield* install("surat_lain")

        yield* Effect.forEach([people.sari, people.budi], (userAccountId) =>
          Effect.promise(
            () => client`insert into "authorization".application_consents
              (tenant_id, application_id, user_account_id, scopes)
              values (${tenantId}, ${mail.id}, ${userAccountId}, ${wanted})`,
          ),
        )

        const itself = (id: string) => ({
          principal: {
            userAccountId: id,
            sessionId: `application:${id}`,
            authentication: "application" as const,
          },
          tenantId,
        })

        const mailFor = (userAccountId: string) => ({
          principal: {
            userAccountId,
            sessionId: `application:${mail.id}`,
            authentication: "delegated" as const,
            applicationId: mail.id,
          },
          tenantId,
        })

        yield* Effect.gen(function* () {
          const party = yield* PartyService
          const book = yield* PartyContactService
          const sales = yield* SalesDocumentService
          const documents = yield* DocumentsService
          const helpdesk = yield* HelpdeskService

          const buyer = yield* party.create({ ...admin, kind: "organization", name: "PT Maju" })
          yield* party.assignRole({ ...admin, partyId: buyer.id, role: "customer" })

          const customerIn = Effect.fnUntraced(function* (legalEntityId: string, email: string) {
            const relationship = yield* party.createRelationship({
              ...admin,
              partyId: buyer.id,
              legalEntityId,
              kind: "customer",
            })

            return yield* sales.createPartyCustomer({
              ...admin,
              partyRelationshipId: relationship.id,
              email,
            })
          })

          const inJakarta = yield* customerIn(jakarta, "kantor@maju.test")
          const inMedan = yield* customerIn(medan, "medan@maju.test")

          const rina = yield* book.addContact({
            ...admin,
            partyId: buyer.id,
            name: "Rina",
            jobTitle: "Pembelian",
            email: "rina@maju.test",
          })

          const supplier = yield* party.create({
            ...admin,
            kind: "organization",
            name: "CV Kertas",
          })

          yield* book.addContact({
            ...admin,
            partyId: supplier.id,
            name: "Rina",
            email: "rina@maju.test",
          })

          // ---- Who wrote this?

          const whoIs = (who: typeof admin, email: string) =>
            documents.correspondents({ ...who, email })

          const sari = mailFor(people.sari)
          const known = yield* whoIs(sari, "Rina@Maju.test")

          assert.deepInclude(known, { more: false, denied: [] })
          assert.deepStrictEqual(
            known.contacts.map(({ partyName, name }) => [partyName, name]),
            [
              ["CV Kertas", "Rina"],
              ["PT Maju", "Rina"],
            ],
          )
          assert.deepStrictEqual(known.contacts[1], {
            id: rina.id,
            name: "Rina",
            jobTitle: "Pembelian",
            partyId: buyer.id,
            partyName: "PT Maju",
          })
          assert.deepStrictEqual(
            known.customers
              .map(({ id, legalEntityId }) => ({ id, legalEntityId }))
              .toSorted((left, right) => left.id.localeCompare(right.id)),
            [
              { id: inJakarta.id, legalEntityId: jakarta },
              { id: inMedan.id, legalEntityId: medan },
            ].toSorted((left, right) => left.id.localeCompare(right.id)),
          )

          // The address of the customer itself, without a contact.
          const office = yield* whoIs(sari, "kantor@maju.test")
          assert.deepStrictEqual(office.contacts, [])
          assert.deepStrictEqual(
            office.customers.map(({ id }) => id),
            [inJakarta.id],
          )
          assert.deepStrictEqual(yield* whoIs(sari, "asing@lain.test"), {
            contacts: [],
            more: false,
            customers: [],
            denied: [],
          })

          // A seller of Medan sees no contacts, is told so, and no customer of Jakarta.
          const limited = { contacts: [], more: false, denied: ["party.party" as const] }
          const seller = as(people.seller)

          assert.deepStrictEqual(yield* whoIs(seller, "kantor@maju.test"), {
            ...limited,
            customers: [],
          })
          assert.strictEqual((yield* whoIs(seller, "medan@maju.test")).customers[0]?.id, inMedan.id)
          assert.strictEqual(
            (yield* Effect.flip(whoIs(as(people.stranger), "rina@maju.test")))._tag,
            "AuthorizationDenied",
          )
          assert.strictEqual(
            (yield* Effect.flip(whoIs(sari, "Rina <rina@maju.test>")))._tag,
            "SchemaError",
          )

          // ---- One letter gives one ticket.

          const letter = {
            legalEntityId: jakarta,
            title: "Kertas datang basah",
            customerId: buyer.id,
            sourceReference: "<1234.abc@maju.test>",
          }

          const [ticket, twin] = yield* Effect.all(
            [
              helpdesk.createTicket({ ...sari, ...letter }),
              helpdesk.createTicket({ ...sari, ...letter }),
            ],
            { concurrency: 2 },
          )

          assert.strictEqual(twin.id, ticket.id)
          assert.deepInclude(ticket, { requester: people.sari, customerId: buyer.id })
          assert.deepStrictEqual(ticket.source, {
            applicationId: mail.id,
            reference: letter.sourceReference,
          })

          const again = yield* helpdesk.createTicket({ ...sari, ...letter, title: "Lain" })
          assert.deepInclude(again, { id: ticket.id, title: letter.title })

          // A number is not lost to the second attempt.
          const next = yield* helpdesk.createTicket({ ...sari, legalEntityId: jakarta, title: "x" })
          assert.strictEqual(
            Number(next.number.split("/").at(-1)),
            Number(ticket.number.split("/").at(-1)) + 1,
          )
          assert.deepStrictEqual(next.source, { applicationId: mail.id, reference: null })

          const refusedFor = (who: Parameters<typeof helpdesk.createTicket>[0]) =>
            Effect.map(Effect.flip(helpdesk.createTicket(who)), (error) =>
              "reason" in error ? error.reason : error._tag,
            )

          // Budi got the same letter, and may not read the ticket of somebody else.
          assert.strictEqual(
            yield* refusedFor({ ...mailFor(people.budi), ...letter }),
            "has_a_ticket",
          )
          assert.strictEqual(
            yield* refusedFor({ ...as(people.sari), ...letter }),
            "not_an_application",
          )
          // Without the consent of the person it may do nothing for them.
          assert.strictEqual(
            yield* refusedFor({ ...mailFor(people.admin), ...letter }),
            "AuthorizationDenied",
          )

          // Another application has letters of its own, and a shared mailbox has nobody in front of it.
          const shared = yield* helpdesk.createTicket({ ...itself(otherMail.id), ...letter })
          assert.notStrictEqual(shared.id, ticket.id)
          assert.strictEqual(shared.requester, otherMail.id)
        }).pipe(Effect.provide(erpChainLayers(client, [], authorization)))
      }),
    ),
  60_000,
)
