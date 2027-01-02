import { and, asc, eq, inArray, or } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import { customers } from "../../../../db/schema/sales.ts"
import { Database } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  reachingCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { SalesCapabilities } from "./capabilities.ts"
import { FindCustomersInput } from "./documents-contract.ts"

const maxCustomers = 50

/** Finds who somebody is to Sales, by an address or by the parties that they belong to. */
export const makeFindCustomers = Effect.gen(function* () {
  const database = yield* Database
  const reaching = reachingCommand(yield* AuthorizationService)

  return Effect.fn("SalesDocumentService.findCustomers")(function* (
    input: Schema.Codec.Encoded<typeof FindCustomersInput>,
  ) {
    const { decoded, within } = yield* reaching(
      FindCustomersInput,
      SalesCapabilities.customerRead,
    )(input)

    return yield* database.query(
      (db) =>
        db
          .select({
            id: customers.id,
            name: customers.name,
            partyId: customers.partyId,
            legalEntityId: customers.legalEntityId,
          })
          .from(customers)
          .where(
            and(
              eq(customers.tenantId, decoded.tenantId),
              or(
                eq(customers.email, decoded.email),
                inArray(customers.partyId, [...decoded.partyIds]),
              ),
              within(customers.legalEntityId),
            ),
          )
          .orderBy(asc(customers.name), asc(customers.id))
          .limit(maxCustomers),
      "sales.customer.find",
    )
  })
})
