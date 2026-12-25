# ADR-0206: Exchange Indonesian Tax Invoices by File

- Status: Accepted
- Implementation: Implemented
- Implemented in: `a55ed32e` (2026-12-24), `25c108e0` (2026-12-25)
- Date: 2026-12-24
- Amends: ADR-0111 (decision 3: a person uploads the file, so there is no adapter and no job)
- Compatible with: ADR-0016, ADR-0119, ADR-0136, ADR-0172, ADR-0200, ADR-0205
- Supersedes: None
- Superseded by: None
- Changes: `extensions/localization_id/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Rules: [`../../extensions/localization_id/RULES.md`](../../extensions/localization_id/RULES.md)
> - How to use it: [`../operations/coretax-tax-invoices.md`](../operations/coretax-tax-invoices.md)
> - Tax numbers of places: [`./0205-give-a-place-of-business-its-own-tax-number.md`](./0205-give-a-place-of-business-its-own-tax-number.md)

## Context

An Indonesian company reports each taxable sale as a tax invoice in Coretax, the system of the tax
authority. Coretax gives the invoice its number, which has
[17 digits](https://news.ddtc.co.id/literasi/kamus/1811165/update-2025-apa-itu-kode-dan-nomor-seri-faktur-pajak)
and starts with the transaction code. Many invoices are entered by importing an
[XML file](https://www.sipajak.com/post/format-xml-faktur-pajak-coretax) of the authority's template. A direct
connection goes through a licensed provider.

Odoo and SAP Business One also make this XML. Two things go wrong when a system only makes the file: an invoice
is reported twice, because nothing remembers that it was in an earlier file, and a missing number of a buyer is
filled in with a guess that the authority accepts and the buyer cannot use.

## Decision

1. **Our invoice and the tax invoice are two documents.** The extension owns the tax invoice, with its own state
   and the number that Coretax gave. Our invoice number goes along as the reference. Billing knows nothing of it.
2. **A file is made once and kept as it was.** The client chooses its id, so a repeated request returns the same
   file. PostgreSQL lets nobody change it, and lets an invoice have one live tax invoice.
3. **The answer is recorded by a person:** the number, a rejection, or a later cancellation. After a rejection or a
   cancellation the invoice can be exported again.
4. **An incomplete invoice stays out, with the reasons.** One such invoice refuses the whole file, so nobody
   believes that it was in there. Nothing is guessed: no place number is made up, and a buyer with several places
   needs a choice.
5. **The transaction code follows from the rate that was charged.** At 11 percent the code is 04 and the tax base
   is 11/12 of the price; at 12 percent it is 01 and the base is the price. The tax in the file is the tax we
   invoiced, checked against that calculation within one rupiah. We never send another amount than the
   customer saw.
6. **What needs a judgement is entered in Coretax by hand for now:** other transaction codes, exempt sales,
   returns, foreign buyers, and an order with money received before its invoice. A tax adviser has to confirm how
   advances are reported (ADR-0200, decision 8), and a wrong tax invoice costs more than a manual one.
7. **Units are mapped to the codes of Coretax.** Common units are built in. A tenant sets the others; an unknown
   unit is a reason to stay out, and not "other".

## Alternatives considered

- **A tax number field on our invoice:** it cannot hold a rejection and a second attempt, and puts one country
  into Billing.
- **A connection through a provider:** each company needs a contract first. The file works today, and a
  connection can later record its answers through the same commands.
- **Calculate the tax again for the file:** the file could then differ from the invoice, which is the error this
  should find.
- **Leave incomplete invoices out and export the rest:** the person has to notice what is missing.

## Consequences

- Somebody uploads the file and records the numbers. Recording takes many at once.
- The authority changes its template now and then. The file follows template 1.4; a change is a change in one
  file, `coretax-xml.ts`, and earlier files stay as they were.
- No file has been imported into the real Coretax yet. The first tenant should try one invoice first.
- A credit note after a tax invoice still needs a return document in Coretax, which this does not make.

## Implementation status

The rules are in `extensions/localization_id/RULES.md` (`LID-*`). Tests: `extensions/localization_id/tests/tax-invoices.test.ts`
compares the file with the template, and `tests/chains/tax-invoices.postgres.test.ts` runs from a delivered
order to a cancelled tax invoice. There is no screen.

Joined invoices, 2026-12-25: article 32 of PER-11/PJ/2025 allows one tax invoice for the deliveries to one buyer within
one calendar month, made at the latest at its end. An invoice that joins deliveries of another month therefore stays out
of a file (`LID-FILE-1`). Advances stay manual, and not only for lack of advice: the import file has no field for them.
How to enter them is in [coretax-tax-invoices.md](../operations/coretax-tax-invoices.md).
