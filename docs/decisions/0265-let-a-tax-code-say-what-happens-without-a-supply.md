# ADR-0265: Let a Tax Code Say What Happens Without a Supply

- Status: Accepted
- Implementation: Partial
- Date: 2026-12-28
- Compatible with: ADR-0016, ADR-0098, ADR-0111, ADR-0172
- Amends: ADR-0263 (decision 6: the input tax follows the tax code instead of only being shown)
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/tax/RULES.md`, `erp/modules/billing/RULES.md`, `extensions/localization_id/RULES.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Goods that never come: [`./0263-decide-about-goods-that-never-come.md`](./0263-decide-about-goods-that-never-come.md)
> - The neutral tax module: [`./0098-adopt-a-neutral-tax-module.md`](./0098-adopt-a-neutral-tax-module.md)

## Context

ADR-0263 shows the input tax of goods that never came and posts nothing for it. In Indonesia that is not enough. The tax
office tests whether money, goods, and documents moved, and refuses the deduction when the goods did not (SE-45/PJ/2021,
part E.5). The seller replaces or cancels the tax invoice, and a buyer who reported it amends the return (PER-11/PJ/2025,
articles 48 to 50). No text that we found names this exact case, so a tax adviser still has to confirm the reading.

Other countries answer otherwise. In some the deduction stays after a proven loss. So the answer cannot be in billing.

## Decision

1. **The purchase tax code says what happens to its input tax when the supply never takes place:** a person looks at it
   (`review`), the deduction stays (`stays`), or it falls away (`falls_away`). Every code starts with `review`.
2. **A localization gives the value with its codes.** The Indonesian PPN code has `falls_away`. A country without a
   localization sets it on its own codes. No module asks for a country, so one tenant can have several.
3. **Billing combines it with the outcome.** When the tax falls away, a claim waits for the supplier to change its document,
   and its credit note takes the tax back as always. A loss takes the tax with it, in the same journal and account, and the
   approver decides about both amounts together.
4. **A decision keeps its bills:** units, input tax, and what the code said that day. So it is known which bill, and with it
   which tax return, is concerned. A later change of the code does not change a decision.
5. **What is undone gives its tax back,** to the bill that the goods or the credit note explain, and all parts add up to the
   whole.

## Alternatives

- **A rule by country in billing.** Every new country would then change billing, and a legal entity has no single country of
  tax.
- **A function that the localization registers.** It can say more, but nobody can see or change it, and a country without
  code of its own would have nothing.
- **A setting of the legal entity.** One entity can buy with several taxes that differ here.
- **Always take the tax off.** That is wrong where the deduction stays, and it hides the claim on the supplier's document.

## Consequences

- The journal is dated when the loss is decided. The return of the month of the bill is amended by a person; the decision
  names the bills and their days.
- A code that exists already keeps `review` until somebody sets it (`setUndeliveredTax`). Running the setup again changes
  nothing.
- Nobody is reminded yet that a claim waits for a document. The list of decisions shows it, and a situation needs a text on
  the screens.

## Implementation status

- [x] The value on the tax code, with the Indonesian one
- [x] The bills and the tax of a decision, posted and put back
- [x] The mockup, `E24`
- [ ] A situation for claims that wait too long, from January 2027
- [ ] The confirmation of a tax adviser for the Indonesian value
