# ADR-0229: Give Work Back When Its Owner Cannot Do It

- Status: Accepted
- Implementation: Implemented
- Implemented in: `41b5eb2a` (2026-12-25)
- Date: 2026-12-25
- Amends: ADR-0129 (an owner stays until somebody assigns another)
- Compatible with: ADR-0030, ADR-0174, ADR-0198, ADR-0199, ADR-0223
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/authorization.md`, `docs/proposals/depth-foundations.md`, `extensions/helpdesk/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Situations: [`./0129-adopt-situations-escalation-and-follow.md`](./0129-adopt-situations-escalation-and-follow.md)
> - Current rules: [`../architecture/authorization.md`](../architecture/authorization.md)

## Context

Taking a situation stops its escalation. When the person who took it was suspended or left, it kept their name: nobody
escalated it and nobody was told. The warning of a late ticket went to an assignee who could not sign in. Access ends
at the moment of suspension, but the work behind it did not go anywhere.

An administrator who suspends somebody also could not see what stands in that person's name.

What others do:

| System | Behavior |
| --- | --- |
| Microsoft Dataverse | A user can be [deleted for good only after all their records are reassigned](https://learn.microsoft.com/power-platform/admin/delete-users), which the administrator does by hand |
| Oracle Sales | [Recommends to transfer](https://docs.oracle.com/en/cloud/saas/sales/fasqa/what-are-the-best-practices-when-an-employee-leaves-the-company.html) everything a leaver owns. Accounts and contacts have no owner until somebody assigns one |

Both leave the time between leaving and reassigning open, and that is when a deadline is missed.

## Decision

1. **A situation whose owner can no longer own it goes back.** The test is the one for assigning it: the right to own
   situations in its legal entity. So it covers a suspension, a removal, an expired role, and a move to another company.
2. **It waits as if nobody had taken it.** Its escalation starts again from that moment, not from when it was found:
   the people who hear of it now had no part in the delay. Its age stays visible.
3. **Everybody who may own it is told at once,** with a notice of its own kind, `returned`. They had reason to
   believe that somebody was on it.
4. **The worker does it when it next looks,** not the command that suspends. Access ends in many ways, some of them only
   because a day has passed, and one check covers all of them.
5. **A deadline warning for a ticket goes to who can assign it, when its assignee cannot work on it.** The ticket keeps the
   assignee, because who had it is a fact of its history that no job changes.
6. **An administrator can read what stands in a person's name,** before or after they leave: open situations, tickets,
   teams they own, members they manage, duty exceptions they answer for, and decisions delegated to them. These
   are counts per kind and no documents, because the right to manage members gives no right to read those.
7. **Each owner counts its own.** Authorization asks the modules and knows none of them.
8. **Suspending is never refused because of open work.** Taking access away must be possible at any moment.

## Alternatives

- **Hand everything to the manager.** A manager may not have the right, and would own work without knowing. They hear
  of it like everybody else who may take it.
- **Name a successor when suspending.** Different work needs different people. Each kind already has a command to
  hand it over.
- **Give tickets back too.** A ticket can wait for an answer of the customer who knows this agent. A person decides.
- **Tasks for joining.** A new member asks for access (ADR-0223) and gets a role from a template (ADR-0199). Equipment and
  contracts belong to human resources, which is an extension.

## Consequences

- A short suspension by mistake also gives situations back. The owner takes them again.
- When the module that owns a type refuses the worker, its situations stay as they are, as in ADR-0129.
- The count is of now. It is no gate and no record of a handover.

## Validation

`tests/chains/leaving-member.postgres.test.ts`: an owner who stays, one who is suspended, one who is removed, who is told and how
often, the warning of a ticket, and the counts before and after.
