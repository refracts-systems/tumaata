# Indonesian Localization Rules

> **Status:** Current rules owned by the Indonesian localization (ADR-0111, ADR-0172). This file wins over
> ADR text for what the extension does now; the ADRs named here record why.
>
> **Does not own:** Invoices and their tax (`billing`, `tax`), the numbers and places of a party (`party`),
> or advances (`settlement`).

Each rule has an identifier that the test enforcing it names as `[ID]`; `tests/architecture/modules.test.ts`
fails when a rule has no such test or a test names an unknown rule.

Why: [ADR-0206](../../docs/decisions/0206-exchange-indonesian-tax-invoices-by-file.md),
[ADR-0205](../../docs/decisions/0205-give-a-place-of-business-its-own-tax-number.md),
[ADR-0208](../../docs/decisions/0208-withhold-income-tax-as-its-own-document.md).

### `LID-FILE-1` A file holds only invoices that are complete

An invoice goes into a file for Coretax when every line is charged at 11 percent (code 04, with a tax base of
11/12 of the price) or every line at 12 percent (code 01), the tax differs less than one rupiah from what
Coretax calculates, each line names a product whose unit has a Coretax code, our place and the buyer are
identified, and it was not credited, paid in advance, or taken over from a previous system. An invoice that
joins deliveries is dated in the calendar month of all of them. A buyer is
identified by its NPWP with one valid place, or a person by a NIK with an address. One invoice that misses
something refuses the whole file with the reasons per invoice. Nothing is guessed or filled in.

### `LID-FILE-2` A file never changes and is made once

The client chooses the id of a file. The same request again returns the same file; another request under that
id is refused. PostgreSQL refuses to change, delete, or truncate a file.

### `LID-TAX-1` An invoice has at most one live tax invoice

A tax invoice is `exported` until somebody records what Coretax answered: `numbered` with the 17 digits, or
`rejected` with a reason. A numbered one can become `cancelled` with a reason. After a rejection or a
cancellation the invoice can be in another file. Several outcomes are recorded together or not at all, and a
number belongs to one tax invoice and starts with its transaction code.

### `LID-UNIT-1` A unit of measure needs a Coretax code

Common units have one built in. A tenant sets the code of any other unit, or another code for a common one,
from the list of Coretax.

### `LID-AUTH-1` Tax invoices are denied by default

Reading them needs `localization_id.tax_invoice.read` and making a file or recording an outcome needs
`localization_id.tax_invoice.export`, each for the legal entity, next to the right to read the invoices, the
customers, and the orders. Unit codes need `localization_id.setup.apply` for the tenant.

### `LID-TAX-2` PPN on goods that never came is not deducted

The setup makes the purchase code of PPN with `falls_away` (`TAX-SUPPLY-1`): the PPN of a loss becomes part of the loss, and
a claim waits for the supplier to replace or cancel its tax invoice. Codes from before are not changed by the setup.
Why: [ADR-0265](../../docs/decisions/0265-let-a-tax-code-say-what-happens-without-a-supply.md).

### `LID-WHT-1` Withheld tax lowers what we owe the supplier, once per line

Withholding income tax names a bill, its lines, a tax object, and a day on or after the bill. The tax is the
lines without VAT, or the smaller base that somebody names, times the rate of that day, in whole rupiah and
rounded down. It is doubled for a supplier without an NPWP, or a person without a NIK, where the tax object
says so. The payable goes down and the liability to the authority goes up in the same transaction. A line is
withheld from once. A credited bill needs a base. The client chooses the id, so a repeated request withholds
once.

### `LID-WHT-2` A withholding is cancelled, never changed

A cancellation has a reason and a day. It posts the opposite journal, opens the bill again, and frees the lines.
PostgreSQL refuses any other change, apart from the certificate number, which is given once and is unique.

### `LID-WHT-3` The company sets its tax objects

A tax object has the code of the authority, a name, a rate from a day on, whether it is doubled, and the
liability account. There is no built-in list. A withholding keeps the name and the rate it used.

### `LID-WHT-4` Withholding is denied by default

Reading needs `localization_id.withholding.read` and withholding, cancelling, and the certificate number need
`localization_id.withholding.record`, each for the legal entity of the bill, next to the rights to post and to
settle. Tax objects need `localization_id.setup.apply` for the tenant.
