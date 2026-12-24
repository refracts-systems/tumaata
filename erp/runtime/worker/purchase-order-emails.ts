import * as Effect from "effect/Effect"

import {
  CommunicationCapabilities,
  PurchaseOrderEmailService,
} from "../../modules/communication/mod.ts"
import { ProcessCommunicationJobTypes } from "../../modules/process/mod.ts"
import { ProcurementCapabilities } from "../../modules/procurement/mod.ts"
import { runEmailsOnce } from "./email-delivery.ts"

/** One pass of the purchase order e-mail worker (ADR-0189), which rereads each order first. */
export const runPurchaseOrderEmailsOnce = Effect.fn("PurchaseOrderEmails.runOnce")(
  (input: Parameters<typeof runEmailsOnce>[1]) =>
    runEmailsOnce(
      {
        name: "purchase order",
        jobType: ProcessCommunicationJobTypes.purchaseOrderSend,
        capabilities: [
          CommunicationCapabilities.communicationSend,
          ProcurementCapabilities.purchaseOrderRead,
        ],
        emails: PurchaseOrderEmailService,
      },
      input,
    ),
)
