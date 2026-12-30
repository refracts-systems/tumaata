# ADR-0277: Keep Why a Rule Changed

- Status: Accepted
- Implementation: Partial (the reason shows beside a rule and in the search from January 2027)
- Date: 2026-12-30
- Compatible with: ADR-0091, ADR-0128, ADR-0191, ADR-0220, ADR-0241, ADR-0260, ADR-0261, ADR-0264
- Amends: None
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/authorization.md`, the rules of Billing

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The same for a product: [`./0220-change-a-product-with-a-kept-reason.md`](./0220-change-a-product-with-a-kept-reason.md)
> - Exceptions with a reason: [`./0264-treat-one-supplier-differently-until-a-day.md`](./0264-treat-one-supplier-differently-until-a-day.md)
> - The process engine: [`./0091-adopt-framework-and-flagship-erp.md`](./0091-adopt-framework-and-flagship-erp.md)
> - Current rules: [`../architecture/authorization.md`](../architecture/authorization.md#why-a-rule-changed)

## Context

A company sets many rules: from which amount a manager approves, how far a bill may differ from its order, who needs a
second factor. Exceptions for one supplier or one person already need a reason. The rules themselves kept only who changed
them, and several also lost their earlier value. A year later nobody knows why the limit is 50 million, so nobody dares to
change it.

On 2026-12-30 the maintainer brought a proposal for documentation that lives in Process Studio, with a history of
decisions at each step. It cites a study of 23 ERP practitioners, in which project documentation moved from formal records to
messages and recordings ([abstract](https://uia.brage.unit.no/uia-xmlui/handle/11250/3115233?show=full)). The process engine
is deferred (ADR-0091), but the rules are in use today.

## Decision

1. **A rule changes only together with why.** The reason is required and has at most 1,000 characters. A link to the longer
   talk, such as a message or a recording, is optional and must be `https`. The talk itself is not copied.
2. **One history for every kind of rule.** A record names the kind, which one, the legal entity, what counted before, what
   counts since, who, when, and why. What counted before is also named when it was the default.
3. **The owner of a rule writes the record in the transaction of the change** (`changeRule`). Both are kept, or neither.
   Changes of one rule wait for each other, so no value is missing between two records.
4. **Saving what already counts keeps nothing.**
5. **An approval policy that waits for a simulation is no change yet.** It keeps its reason, which moves into the history when
   it is activated. A version entered before this rule has none, and is entered again.
6. **For a new duty rule the reason is its risk.** It already says why both duties should be apart.
7. **Whoever may read a rule may read why it is so,** in the same legal entities. There is no capability of its own. The
   reason can be searched by its words.
8. **The history is never changed, deleted, or truncated.** A wrong reason is corrected by the next change.
9. **Invariants are not rules in this sense.** That a journal balances is decided by its module, and no company changes it.
   Process Studio may show such an invariant and never owns it.

## Alternatives

- **A reason column in each table of settings.** Five of them hold only the current value, so each would need its own history,
  and a search would read them all.
- **Wait for Process Studio and attach the reason to a step.** Most rules belong to no step, and every change until then
  would stay unexplained. A step can show this history later.
- **An optional reason.** It is left empty exactly where it is missed later.
- **Store chats and recordings.** They need their own retention, search, and privacy rules, and the tools that hold them exist.
- **A capability of its own for reading the history.** Somebody who sees the limit could then not see why it is there.

## Consequences

- The commands of these rules refuse a request without a reason. The one screen that sends such a command, the credit limit
  of a customer, asks for it.
- What was a `DELETE` of a duty rule, an inspection rule, or the payment term of a party became a `POST` to `…/removal`,
  because it says why.
- The first payment term that an import gives a party is loaded, not changed, so it has no record. A new payment term has
  none either: it counts for nobody until a party gets it.
- Changes made before this have no reason, and none is made up for them.
- Another kind of rule joins by calling `changeRule` and naming its read capability in `erp/runtime/adapters/rule-readers.ts`.
- The record of sign-in rules and the rows of look-alike rules stay, because the running rules are read from them.

## Implementation status

- [x] Approval policies and the team for their exceptions
- [x] Bill tolerances and what happens with look-alike bills
- [x] The levels of payment reminders
- [x] Duty rules, the access policy, and the sign-in rules
- [x] `GET /rule-changes`, by kind, legal entity, and words
- [x] The credit limit of a customer, with the reason in its form
- [x] Payment terms and who has which, inspection rules, and service targets
- [ ] The reason beside the rule, and rules in the search, from January 2027
