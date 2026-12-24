// Deny by default: a tenant administrator must grant each capability before it takes effect.
export const CommunicationCapabilities = {
  historicalDispatchRecord: "communication.historical_dispatch.record",
  /** Previews a rendered communication and reads its delivery attempts; sends nothing. */
  communicationRead: "communication.communication.read",
  /** Sends a communication to people outside the tenant, or retries a send. It cannot be undone. */
  communicationSend: "communication.communication.send",
  /** Decides from which severity on users get an e-mail they turned off. */
  emailRequirementConfigure: "communication.email_requirement.configure",
  /** Sees what would be sent, what is held, and what became of each run. */
  reminderRead: "communication.reminder.read",
  /** Starts a reviewed run, which writes to customers, and withdraws what has not left yet. */
  reminderRunStart: "communication.reminder_run.start",
  reminderHoldSet: "communication.reminder_hold.set",
  reminderPolicyConfigure: "communication.reminder_policy.configure",
} as const
