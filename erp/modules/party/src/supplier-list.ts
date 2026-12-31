import { and, eq, sql } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { parties, partyRelationships } from "../../../../db/schema/party.ts"
import { Uuid, wordsMatch } from "../../../../framework/foundation/mod.ts"
import {
  documentList,
  type DocumentList,
  listPage,
} from "../../../../framework/modules/list-filters/mod.ts"
import { PartyCapabilities } from "./capabilities.ts"
import { balanceField, PartyBalance, PartyBalances, withBalances } from "./party-balances.ts"

export const ListedSupplier = Schema.Struct({
  /** The relationship of the supplier with the legal entity. */
  id: Uuid,
  partyId: Uuid,
  name: Schema.String,
  active: Schema.Boolean,
  /** The same party buys from this legal entity too. */
  customerToo: Schema.Boolean,
  /** Null for a reader who may not read the bills. */
  balance: Schema.NullOr(PartyBalance),
})

export const SupplierPage = listPage(ListedSupplier.fields)

/** The suppliers of one legal entity by name, those without a purchase order included. */
export type SupplierList = DocumentList<Schema.Schema.Type<typeof ListedSupplier>>

export const SupplierList = Context.Service<SupplierList>("tumaata/SupplierList")

const customerToo = sql<boolean>`exists (
  select from ${partyRelationships} as other
  where other.tenant_id = ${partyRelationships.tenantId}
    and other.legal_entity_id = ${partyRelationships.legalEntityId}
    and other.party_id = ${partyRelationships.partyId}
    and other.kind = 'customer'
)`

export const SupplierListLive = Layer.effect(
  SupplierList,
  Effect.gen(function* () {
    const balances = yield* PartyBalances

    const suppliers = yield* documentList({
      name: "party.supplier_list",
      read: PartyCapabilities.partyRelationshipRead,
      documents: {
        table: partyRelationships,
        id: partyRelationships.id,
        tenantId: partyRelationships.tenantId,
        legalEntityId: partyRelationships.legalEntityId,
      },
      only: sql`${partyRelationships.kind} = 'supplier'`,
      order: { named: parties.name },
      search: (words) =>
        words.trim() === ""
          ? undefined
          : sql`exists (
              select from ${parties}
              where ${parties.tenantId} = ${partyRelationships.tenantId}
                and ${parties.id} = ${partyRelationships.partyId}
                and ${wordsMatch(parties.name, words)}
            )`,
      fields: (scope) =>
        Effect.map(
          balanceField(balances, scope, { side: "payable", party: partyRelationships.partyId }),
          (balance) => ({
            supplier: {
              kind: "reference",
              target: "party.party",
              column: partyRelationships.partyId,
            },
            status: {
              kind: "choice",
              options: {
                active: sql`${partyRelationships.active}`,
                inactive: sql`not ${partyRelationships.active}`,
              },
            },
            also: { kind: "choice", nullable: true, options: { customer: customerToo } },
            ...balance,
          }),
        ),
      ranked: {},
      page: (db, { where, orderBy, limit, position }) =>
        db
          .select({
            document: {
              id: partyRelationships.id,
              partyId: partyRelationships.partyId,
              name: parties.name,
              active: partyRelationships.active,
              customerToo,
            },
            position,
          })
          .from(partyRelationships)
          .innerJoin(
            parties,
            and(
              eq(parties.tenantId, partyRelationships.tenantId),
              eq(parties.id, partyRelationships.partyId),
            ),
          )
          .where(where)
          .orderBy(...orderBy)
          .limit(limit),
    })

    return yield* withBalances(suppliers, "payable")
  }),
)
