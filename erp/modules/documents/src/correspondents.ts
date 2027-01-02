import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { PartyContactService } from "../../party/mod.ts"
import { SalesDocumentService } from "../../sales/mod.ts"
import { type Correspondents, CorrespondentsInput } from "./contract.ts"

const noContacts = { contacts: [], more: false }

/** Finds the contacts and customers behind an e-mail address, each from its owner (ADR-0317). */
export const makeCorrespondents = Effect.gen(function* () {
  const book = yield* PartyContactService
  const sales = yield* SalesDocumentService

  return Effect.fn("DocumentsService.correspondents")(function* (
    input: Schema.Codec.Encoded<typeof CorrespondentsInput>,
  ) {
    const { email: written, ...scope } =
      yield* Schema.decodeUnknownEffect(CorrespondentsInput)(input)

    // Every owner keeps addresses in small letters.
    const email = written.toLowerCase()

    const known = yield* book.findContacts({ ...scope, email }).pipe(
      Effect.map((found) => ({ ...found, denial: undefined })),
      Effect.catchTag("AuthorizationDenied", (denial) => Effect.succeed({ ...noContacts, denial })),
    )

    const partyIds = [...new Set(known.contacts.map(({ partyId }) => partyId))]

    const customers = yield* sales
      .findCustomers({ ...scope, email, partyIds })
      .pipe(
        Effect.catchTag("AuthorizationDenied", (denial) =>
          known.denial === undefined ? Effect.succeed(null) : Effect.fail(denial),
        ),
      )

    return {
      contacts: known.contacts,
      more: known.more,
      customers: customers ?? [],
      denied: [
        ...(known.denial === undefined ? [] : (["party.party"] as const)),
        ...(customers === null ? (["sales.customer"] as const) : []),
      ],
    } satisfies Correspondents
  })
})
