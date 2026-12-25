# ADR-0208: Withhold Income Tax as Its Own Document

- Status: Accepted
- Implementation: Implemented
- Implemented in: `af637e80` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0111 (decision 3: withholding settles a bill, and Billing holds no withheld amounts), ADR-0102 (a
  settlement can be released by its source)
- Compatible with: ADR-0016, ADR-0098, ADR-0116, ADR-0136, ADR-0172, ADR-0207
- Supersedes: None
- Superseded by: None
- Changes: `extensions/localization_id/RULES.md`, `erp/modules/billing/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Rules: [`../../extensions/localization_id/RULES.md`](../../extensions/localization_id/RULES.md)
> - How to use it: [`../operations/indonesian-withholding.md`](../operations/indonesian-withholding.md)

## Context

An Indonesian company keeps income tax back from what it pays for services, rent, and more, gives it to the
authority, and gives the supplier a certificate. The tax is due at the
[earliest of payment, availability for payment, and the due date](https://news.ddtc.co.id/berita/nasional/45197/kapan-saat-terutang-pph-pasal-23-begini-penjelasan-djp),
so it can be due while the bill is still unpaid. A supplier without a tax number
[pays twice the rate](https://www.sipajak.com/post/pph-pasal-23) of PPh 23.

SAP calculates it when the bill or when the payment is posted, by setup. Odoo writes it as a negative tax on the
invoice. Dynamics 365 calculates it at payment and
[added an estimate on the invoice](https://learn.microsoft.com/en-us/dynamics365/release-plan/2023wave1/finance-operations/dynamics365-finance/withhold-tax-calculation-during-invoicing).
Each ties the tax to a document that has a day of its own.

## Decision

1. **A withholding is a document of its own,** with its number, its day, and its certificate. It settles a part of
   the bill like a payment does: the payable goes down, and the liability to the authority goes up. The bill, its
   VAT, and the payment stay what they are, and the tax can come before, with, or without a payment.
2. **It belongs to the localization.** Billing knows only that a source settled an amount. Another country can add
   its own kind the same way.
3. **A person decides that a line is withheld from.** The system lists the service lines of bills from which
   nothing was withheld. It cannot know whether a supplier has an exemption or what a contract contains.
4. **The company sets the tax objects,** with the code, the rate by date, and the account. We ship no list, because we
   found no source for the codes that we could check, and a wrong code is a wrong report.
5. **The base is the lines without VAT, or a smaller amount that somebody names,** for example without material.
   After a credit note the system asks for the base and does not guess it.
6. **The tax is in whole rupiah, rounded down.** The supplier never loses more than the rate.
7. **A mistake is cancelled, not edited.** Billing got `releaseSettlement` for it: an opposite settlement under the
   same source and a later day, so that what was owed on an earlier day does not change.
8. **The certificate is made in Coretax by hand,** and its number is recorded here. The sources that we could read
   disagree about the import file for certificates, so we do not write one.

## Alternatives considered

- **An amount withheld on the payment,** as receipts have (ADR-0116): it comes too late when the bill is due
  first, and a bill paid in parts would need shares.
- **A negative tax line on the bill:** the bill would no longer equal the supplier's paper, and the match
  against the order would need an exception.
- **Withhold automatically from every service:** wrong for a supplier with an exemption, and a wrong certificate
  has to be cancelled with the authority.

## Consequences

- The supplier's certificate, the declaration, and the payment to the authority happen outside. The list by period
  has what they need.
- An advance paid for a service is not withheld from until the bill comes. That stays open with the question on
  advances in ADR-0200.
- A bill that is paid in full has nothing left to withhold from. The supplier then has to pay the tax back first.
- Rates and codes should be checked by whoever does the company's taxes.

## Implementation status

Rules `LID-WHT-1` to `LID-WHT-4`. `tests/chains/supplier-withholding.postgres.test.ts` compares the bill, aging, and
the books after withholding, cancelling, and paying. There is no screen.
