# ADR-0297: Search a Flow for Documents That Escape Its Rules

- Status: Accepted
- Implementation: Partial (the mockup; the server comes with the process track)
- Date: 2027-01-01
- Amends: None
- Compatible with: ADR-0018, ADR-0063, ADR-0091, ADR-0103, ADR-0174, ADR-0291, ADR-0296
- Amended by: ADR-0302 (decision 5, the total of a day belongs to the levels of an approval)
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/process-studio.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Proofs of money and stock decisions: [`./0291-prove-the-pure-money-and-stock-decisions.md`](./0291-prove-the-pure-money-and-stock-decisions.md)
> - Checks and a trial on old documents: [`./0296-check-and-replay-a-flow-before-it-is-published.md`](./0296-check-and-replay-a-flow-before-it-is-published.md)

## Context

A trial on old documents finds only what has happened. A step "above Rp500 million goes to the directors" looks complete, yet two orders
of Rp300 million on one day pass without them. Auditors search for such splits after the fact
([Palm Beach County OIG](https://pbc.gov/oig/docs/advisories/Tips_and_Trends-2025-0002-Splitting_Purchases.pdf)).

The prover of ADR-0291 was tried on this rule on 2027-01-01, with the rule written by hand as an aggregate:

| Condition of the step                   | Result                                              | Time          |
| --------------------------------------- | --------------------------------------------------- | ------------- |
| Each order above 500                    | Broken: an order of 1, then an order of 500         | 1.2 s         |
| Also a discount above 10% and above 200 | Broken: 301 already that day, then 200 with 11% off | 1.9 s         |
| The total of the customer on that day   | Proved for every amount                             | 3 s, all told |

The public documentation that was read showed no such search before publishing in SAP, Odoo, Dynamics 365, or Oracle. That is not proof that they
have none. Rule engines have it, and one of them says it leaves amounts that accumulate open
([LexQ](https://lexq.io/en/blog/cedar-verifies-access-who-verifies-decisions)). Rerun scenarios exist elsewhere, for example in
[Camunda Play](https://docs.camunda.io/docs/8.8/components/modeler/web-modeler/collaboration/play-your-process/). On 2027-01-01 the owner
chose to add the search and pinned examples to the flow editor.

## Decision

1. **A flow states rules that must always hold,** as a sentence built from choices: when something is true, a document must pass a step. The
   condition is the amount of one document, the total of one customer or supplier in a day, a failed condition, or every document.
2. **The editor searches for a document that escapes a rule.** It answers with documents that a person can read, not with a formula. A document
   that ends on hold has not escaped.
3. **"Closed" is said only when every case was covered.** The path changes only at a limit and at a branch, so one value between every
   two limits, for each branch, covers all of them. A search that stops early says what it tried. The word "safe" is not used.
4. **The limits of the search are shown:** every approval counts as given, and a split over several days or over several names is not searched.
5. **A condition may look at the total of a day** and not only at one document. The editor offers this when it closes the gap.
6. **An old document can be pinned as an example** with the step that it must pass. Only that step is compared, so the example stays valid when
   other steps are added ([Slaats and others, 2018](https://www.itu.dk/~debois/pdf/bpm18.pdf)).
7. **A new gap or a newly broken example stops publishing.** One that the version in force has as well is shown and does not stop it, because
   the draft makes nothing worse.
8. **Rules and examples belong to a version** and are copied to the next draft. Adding or removing one changes the draft, so another person
   approves it (ADR-0103). A rule that the draft drops is named in the checks.

## Alternatives Considered

- **Only the trial on old documents.** It cannot show a split that nobody has tried yet.
- **Stop publishing on every gap.** An improvement would wait for a gap that already exists.
- **Report splits after the fact.** Still useful for splits over days and names, but the money has left by then.
- **Let a person release a rule alone, with a reason.** One person could then remove the guard and publish.

## Consequences

- The flow format needs a total over a customer or supplier and a day, and the rules and examples of a version.
- A total of a day must be read and written in one transaction. Two orders at the same moment would otherwise both pass.
- A total sends more documents to the directors. The trial of ADR-0296 shows how many.
- A translation from the flow format to a search is needed. The prover is a development dependency today. Whether the server uses it or the
  search over limits of decision 3 is decided when it is built and measured.
- A pinned example keeps the recorded values of a document, so only a person who may open that document sees them.

## Implementation status

- [x] The mockup `E4-atur-alur`, which searches with decision 3
- [ ] A condition on the total of a day
- [ ] The search on the server
- [ ] Rules and examples in a version
- [ ] The application
