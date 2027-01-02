// Deny by default: a tenant administrator must grant each capability before it takes effect.
export const ApplicationReportsCapabilities = {
  /** For applications only; a person who holds it still cannot report. */
  reportRecord: "application_reports.report.record",
  /** Shows a report to whoever may also read what it is about. */
  reportRead: "application_reports.report.read",
} as const
