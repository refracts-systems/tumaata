import { defineModule } from "../../framework/modules/module/mod.ts"
import { HelpdeskCapabilities } from "./src/capabilities.ts"

export const HelpdeskModule = defineModule({
  name: "helpdesk",
  layer: "extensions",
  dependsOn: ["documents", "sales", "situations"],
  schemas: ["helpdesk"],
  capabilities: HelpdeskCapabilities,
  objects: [
    {
      type: "helpdesk.ticket",
      words: { id: "Tiket", en: "Ticket" },
      read: HelpdeskCapabilities.ticketRead,
    },
    {
      type: "helpdesk.service_agreement",
      words: { id: "Kontrak layanan", en: "Service agreement" },
      read: HelpdeskCapabilities.ticketRead,
    },
  ],
  actions: [],
  events: [],
  consumes: [],
  http: ["Helpdesk"],
  pages: [],
  adds: {
    capabilityLimits: {
      "helpdesk.ticket.create": ["legal_entity"],
      "helpdesk.ticket.read": ["legal_entity"],
      "helpdesk.ticket.assign": ["legal_entity"],
      "helpdesk.ticket.resolve": ["legal_entity"],
      "helpdesk.target.configure": ["legal_entity"],
      "helpdesk.service_agreement.configure": ["legal_entity"],
    },
    // A mail client makes a ticket of a letter; people do the rest.
    applicationChanges: ["helpdesk.ticket.create"],
    roles: [
      {
        key: "service_agent",
        scope: "legal_entity",
        versions: [["helpdesk.ticket.create", "helpdesk.ticket.read", "helpdesk.ticket.resolve"]],
      },
      {
        key: "service_manager",
        scope: "legal_entity",
        versions: [
          [
            "helpdesk.service_agreement.configure",
            "helpdesk.target.configure",
            "helpdesk.ticket.assign",
            "helpdesk.ticket.read",
            "situations.situation.read",
          ],
        ],
      },
    ],
    situations: [
      {
        type: "ticket_response_deadline",
        scope: "legal_entity",
        flow: "service",
        nextStep: {
          targetType: "helpdesk.ticket",
          readCapability: "helpdesk.ticket.read",
          messageCode: "situations.next_step.open_ticket",
        },
        words: {
          id: "Batas jawaban tiket",
          en: "Ticket response deadline",
          definition:
            "Nobody has answered a ticket, and half or more of the promised time to the first answer is used.",
        },
      },
      {
        type: "ticket_resolution_deadline",
        scope: "legal_entity",
        flow: "service",
        nextStep: {
          targetType: "helpdesk.ticket",
          readCapability: "helpdesk.ticket.read",
          messageCode: "situations.next_step.open_ticket",
        },
        words: {
          id: "Batas penyelesaian tiket",
          en: "Ticket resolution deadline",
          definition:
            "A ticket is not solved, and half or more of the promised time to solve it is used. A pause while the requester is asked does not count.",
        },
      },
      {
        type: "allowance_used",
        scope: "legal_entity",
        flow: "service",
        nextStep: {
          targetType: "helpdesk.service_agreement",
          readCapability: "helpdesk.ticket.read",
          messageCode: "situations.next_step.open_agreement_use",
        },
        words: {
          id: "Jatah jam kontrak hampir habis",
          en: "Included time nearly used",
          definition:
            "The time worked for a customer reached four fifths of what their service agreement includes, or passed it. The next month, a new agreement, or a correction of the time ends it.",
        },
      },
    ],
  },
})
