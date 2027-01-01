# ADR-0178: Suggest the Next Step for a Situation by Fixed Rules

- Status: Accepted
- Implementation: Implemented
- Implemented in: `a5fafba9` (2026-12-17), `69d95d7a` (2026-12-19)
- Date: 2026-12-17
- Amends: None
- Amended by: ADR-0313 (the target of an overdue invoice is `billing.customer_invoice`)
- Compatible with: ADR-0063, ADR-0129, ADR-0144, ADR-0145
- Supersedes: None
- Superseded by: None
- Changes: None

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Model-generated suggestions, still proposed: [`./0145-suggest-a-next-action-for-one-situation.md`](./0145-suggest-a-next-action-for-one-situation.md)
> - Situations: [`./0129-adopt-situations-escalation-and-follow.md`](./0129-adopt-situations-escalation-and-follow.md)
> - Home screen mapping: [`../proposals/s7-home.md`](../proposals/s7-home.md)

## Context

The S7 role home mockup shows, on each open situation, a suggested next step with its basis, a
"Take it" action, and a dismiss action. ADR-0145 proposes model-generated suggestions and stays
open on six questions: provider, data processing, storage, language, cost, and quality. Its first
alternative, fixed rules per situation type, needs none of those answers, and the owner chose it
as the first step on 2026-12-17.

The situation types today are `receivable_overdue`, `bill_mismatch`, and `approval_waiting`
(ADR-0129).

## Decision

1. **Each situation type has one fixed next step**, kept in code by Situations, with no model and no
   tenant script:
   - `receivable_overdue`: open the overdue invoice (`billing.document`);
   - `bill_mismatch`: open the supplier bill variance (`billing.supplier_bill_variance`);
   - `approval_waiting`: open the request waiting for approval.

   A new situation type names its next step when it is added.

2. **The suggestion is advice, never a fact.** It changes no situation, severity, owner, or
   business record. The next step opens the owning screen; the person confirms there, and the owning
   domain authorizes and validates again.
3. **"Take it" is the existing assign command.** It assigns the situation to the person through
   the Situations `assign` command with its permission (ADR-0129 decision 7). The suggestion adds no new write.
4. **The basis is the situation's own facts**: its type, subject, severity, and age. A person sees
   the suggestion only if they may read the situation and its subject; seeing it grants no right to
   act.
5. **Text is a message code with parameters** (ADR-0144 decision 6), so it is translated like every
   other server message.
6. **No block without a suggestion.** A situation type without a next step, or a person without
   access, gets no suggestion block: no disabled button, placeholder, or sample text.

## Alternatives Considered

- **Model-generated suggestions (ADR-0145).** Can weigh case detail and suggest a person, but needs
  a provider and five more answers. It stays proposed and may later replace or extend these rules.
- **No suggestion block.** Leaves the mockup's block unbuilt although its first form needs no new
  infrastructure.

## Consequences

- The S7 suggestion block can be built from Situations data alone.
- A suggestion names no person to assign to, because there is no team or reporting line yet. The
  mockup's "Assign to a named person" waits for team data or ADR-0145.

## Validation

- Each situation type returns its fixed next step, and a type without one returns no suggestion.
- A person without read access to the subject sees no suggestion.
- "Take it" assigns through the Situations `assign` command and fails without its permission.
- Following the next step changes nothing until the owning command is confirmed.

## Implementation status

Implemented as of 2026-12-19: the Situations service and HTTP API, and the block on the role home in
`apps/web/src/features/situations`. The application is English only until the language choice of
ADR-0144 is built, so the Indonesian text exists but is not shown yet. Situations has no `RULES.md`,
so this record is the reference until it gets one.

- [x] One fixed next step per situation type, kept in code (decision 1)
- [x] Suggestions that write nothing (decision 2)
- [x] "Take it" through the existing `assign` command (decision 3)
- [x] The basis, shown only to a person who may read the situation and its subject (decision 4)
- [x] A message code with parameters from the server (decision 5)
- [x] The text of each message code in Indonesian and English in the web application (decision 5)
- [x] No suggestion for a type without a next step or a person without access (decision 6)
- [x] The suggestion block on the role home, left out when there is no suggestion (decision 6)
