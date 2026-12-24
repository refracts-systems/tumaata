// Deny by default: a tenant administrator must grant each capability before it takes effect.
export const GovernanceCapabilities = {
  decisionRequest: "governance.decision.request",
  decisionDecide: "governance.decision.decide",
  decisionRead: "governance.decision.read",
  /** Writes notes and changes the list of a note one is on. */
  noteWrite: "governance.note.write",
  /** Needed to open a note, and never enough: the note's list decides. */
  noteRead: "governance.note.read",
  auditRead: "governance.audit.read",
} as const
