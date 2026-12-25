# ADR-0174: Narrow Approval Steps with Resolvers

- Status: Accepted
- Date: 2026-12-11
- Implementation: Partial
- Implemented in: `ca7ae368` (2026-12-24), `46aaed62` (2026-12-24), `8f059195` (2026-12-24)
- Amends: ADR-0128 (decision 3: who may decide a step)
- Compatible with: ADR-0006, ADR-0030, ADR-0103, ADR-0170, ADR-0171
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/authorization.md`, `docs/architecture/identity-and-principals.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Tiered approvals: [`./0128-adopt-tiered-approvals-and-delegation.md`](./0128-adopt-tiered-approvals-and-delegation.md)
> - Current rules: [`../architecture/authorization.md`](../architecture/authorization.md#approval-steps-and-delegation)
> - Identity and membership: [`../architecture/identity-and-principals.md`](../architecture/identity-and-principals.md)
> - Proposal, priority 2: [`../proposals/extension-gaps.md`](../proposals/extension-gaps.md)

## Context

Under ADR-0128 a step may be decided by any holder of its approver capability. Tenants ask for "the
requester's direct manager approves purchases up to Rp 5 million", which a capability alone cannot
say: every purchasing supervisor holds the same capability for every requester.

tumaata records no manager today. Party relationships describe business parties (customer, supplier,
employer), not who reports to whom, and the HR extension that would own employment facts is deferred
([`extension-gaps.md`](../proposals/extension-gaps.md#placement-of-hr-and-payroll)). A resolver with
nothing to read would be an extension point with no implementation, so this decision also names where
the first resolver's fact lives.

## Decision

1. **A step may name a resolver.** A resolver is an extension point owned by Approvals that answers,
   for one request, "which members may decide this step". A step without a resolver behaves exactly as
   in ADR-0128.

2. **Resolvers narrow; capabilities decide.** A member may decide a resolved step only if they are in
   the resolver's answer, or are a delegate in force of someone in it (ADR-0128 decision 4), **and**
   hold the step's approver capability at decision time. A resolver never grants a capability. The
   requester is refused at every step, and one person decides one step of a request, as before.

3. **The answer is frozen at submission.** The members a resolver returns are copied onto the
   request step with the resolver's name, alongside the step's capability, so a later change of
   manager does not move a request in flight and the "why this approver" answer names the resolver.

4. **An empty answer fails closed.** If no member satisfies decision 2, because the resolver returned
   nobody, returned only the requester, or returned members without the capability, the step cannot
   be decided. The request becomes an exception with the reason "no approver resolved". It never
   falls back to all holders of the capability.

5. **The exception goes to the policy's owners.** By default these are the holders of
   `approvals.policy.configure`. A policy may also name one team (ADR-0171) to receive it. A holder
   of `approvals.policy.configure` may re-run the resolver on the step after the cause is fixed; the
   re-run is audited and freezes the new answer. The requester may also withdraw and resubmit.

6. **The first resolver is `direct_manager`, read from the membership.** A tenant membership
   (ADR-0030) may name one other membership in the same tenant as its manager. Identity owns the
   fact:
   - an administrator sets it with a new capability, `identity.membership_manager.set`;
   - the optional directory plugin may map it from the directory's manager attribute through the
     tenant-kept mapping, like a team membership;
   - a membership cannot name itself, and the manager must be an active membership.

   `direct_manager` returns the requester's manager only; it does not climb to the manager's manager.
   When `extensions/hr` exists, it sets the same fact through Identity's public command rather than
   keeping a second one.

7. **A policy with a resolver is simulated before it is activated.** Activation is refused until a
   simulation of that exact policy version has run. The simulation replays Approvals' own requests of
   the last 90 days (subject type, amount, requester) against the policy and the current manager
   facts, and reports, per step, how many requests each member would decide and how many would have
   no approver. It reads no Sales or Procurement table. The activation records the simulation it
   relied on.

## Alternatives Considered

- **Resolvers that only suggest:** keep ADR-0128's `candidates` as display advice and let any holder
  decide. Rejected; the tenant asked for routing, and advice that anyone may ignore is not routing.
- **Fall back to all holders when the resolver is empty:** keeps work moving, but silently lets an
  approval pass that the tenant meant to route to one person.
- **Manager as a Party relationship:** Party relates business parties; a reporting line between two
  users would put employment facts into the party model and still need a link to the membership that
  logs in and decides.
- **Wait for the HR extension:** correct ownership in the long run, but HR is deferred, and the
  membership fact can be written by HR later without changing Approvals.
- **Skip-level resolution:** "the manager's manager when the manager is absent" duplicates
  delegation, which already covers absence with dates and audit.

## Consequences

### Positive

- Routing by manager without making Approvals depend on any HR module.
- The same extension point later serves project managers and cost-centre owners.
- Tenants see the effect of a policy before it routes real requests.

### Negative

- Requests can stop on missing data (a requester with no manager) instead of reaching some approver.
- Identity gains a field and a capability; Approvals gains a resolver column, a frozen answer, a
  re-run command, and the simulation.

### Risks

- Tenants with stale manager data see many exceptions. Mitigation: the simulation reports the
  requests that would have no approver before activation.
- A directory's manager attribute may point to someone outside the tenant. Mitigation: the mapping
  accepts only an active membership of the same tenant and otherwise leaves the field unset.

## Validation

- A request whose requester has no manager stops with "no approver resolved" and reaches the policy
  owners.
- A manager without the step capability cannot decide it; their delegate in force can, if the
  delegation covers that capability.
- A policy with a resolver cannot be activated without a recorded simulation of the same version.

## Implementation status

Partially implemented as of 2026-12-24. The current contract is in
[`authorization.md`](../architecture/authorization.md#approval-steps-and-delegation).

- [x] Resolvers narrow a step, the answer is frozen, and an empty one fails closed (decisions 1 to 4)
- [x] The exception reaches the holders of `approvals.policy.configure`, who may re-run the resolver
      with every run kept (decision 5)
- [x] Correction to the second point of Validation: a delegate in force can decide only while the
      delegator still holds the capability, because a delegation moves one they hold (ADR-0128
      decision 4). The delegate of a manager without it cannot (decision 2)
- [x] A policy names a team whose active members also receive the exception (decision 5)
- [x] The requester withdraws, and the subject's owner submits again (decision 5)
- [x] `direct_manager` and the membership's manager, set with `identity.membership_manager.set`
      (decision 6)
- [ ] The directory plugin and `extensions/hr` set the manager (decision 6): neither exists yet
- [x] A draft is simulated before it is activated, and the activation records the simulation
      (decision 7)
