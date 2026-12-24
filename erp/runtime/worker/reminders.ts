import * as Effect from "effect/Effect"

import { CommunicationCapabilities, ReminderService } from "../../modules/communication/mod.ts"
import { AccountingCapabilities } from "../../modules/accounting/mod.ts"
import { BillingCapabilities } from "../../modules/billing/mod.ts"
import { PartyCapabilities } from "../../modules/party/mod.ts"
import { ProcessCommunicationJobTypes } from "../../modules/process/mod.ts"
import { SettlementCapabilities } from "../../modules/settlement/mod.ts"
import { runEmailsOnce } from "./email-delivery.ts"

/** One pass of the reminder worker (ADR-0201), which checks each customer's debt again first. */
export const runRemindersOnce = Effect.fn("Reminders.runOnce")(
  (input: Parameters<typeof runEmailsOnce>[1]) =>
    runEmailsOnce(
      {
        name: "reminder",
        jobType: ProcessCommunicationJobTypes.reminderSend,
        capabilities: [
          CommunicationCapabilities.communicationSend,
          SettlementCapabilities.reportRead,
          BillingCapabilities.documentRead,
          AccountingCapabilities.legalEntityRead,
          PartyCapabilities.partyRead,
        ],
        emails: ReminderService,
      },
      input,
    ),
)
