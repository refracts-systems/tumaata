import { ruleReadersOf } from "../extensions.ts"

/**
 * Every kind of rule whose changes are kept, and the capability that reads it (ADR-0277). An extension
 * names its own.
 */
export const RuleReadersLive = ruleReadersOf({
  "approvals.exception_team": "approvals.policy.read",
  "approvals.policy": "approvals.policy.read",
  "authorization.access_policy": "authorization.role.read",
  "authorization.application": "authorization.tenant_membership.read",
  "authorization.duty_rule": "authorization.duty_rule.read",
  "authorization.sign_in_rules": "authorization.sign_in_rules.configure",
  "billing.bill_lookalikes": "billing.document.read",
  "billing.bill_tolerance": "billing.document.read",
  "communication.reminder_policy": "communication.reminder.read",
  "features.feature": "features.feature.read",
  "settlement.party_term": "settlement.payment_term.read",
  "settlement.payment_term": "settlement.payment_term.read",
})
