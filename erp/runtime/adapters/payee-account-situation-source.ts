import * as Effect from "effect/Effect"

import { PartyCapabilities } from "../../modules/party/mod.ts"
import { PayeeAccountCheckService } from "../../modules/settlement/mod.ts"
import { contributeSituations, type Finding } from "../../modules/situations/mod.ts"

/**
 * Asks for the second person of ADR-0199 decision 7: somebody paid a party whose bank account they had
 * entered, and nobody else has compared the account. Confirming it resolves the situation.
 */
export const PayeeAccountSituationSourceLive = contributeSituations(
  Effect.map(PayeeAccountCheckService, (check) => [
    {
      type: "payee_account_unconfirmed",
      read: (scope) =>
        Effect.map(
          check.unconfirmedPayees(scope),
          (partyIds) =>
            new Map(
              partyIds.map((partyId): [string, Finding] => [
                partyId,
                {
                  subjectType: "party.party",
                  severity: "high",
                  notify: PartyCapabilities.partyBankAccountConfirm,
                },
              ]),
            ),
        ),
    },
  ]),
)
